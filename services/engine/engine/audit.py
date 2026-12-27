"""Audit of the stored Groww history. It reads and reports; it never changes a bar, a ledger or the catalog.

  python -m engine.audit

The judge is NSE's own end of day files (engine/nse_history.py): a second source that did not come through Groww.
  stocks                      which days each share traded, and its day's high, low, open and volume
  Nifty and Bank Nifty F&O    which contracts traded each day, and each contract's high and low
  everything                  the trading calendar
BSE (Sensex) has no second source here, so it gets the calendar and the internal checks only.

Written to the bucket: audit/groww/issues.parquet (one row per series, day and fault) and audit/groww/summary.json.
The run's log is public: it gets counts, names and dates, never a price.
"""
from __future__ import annotations

import json
import sys
import threading
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta

import pyarrow as pa
import pyarrow.parquet as pq

from .groww_history import CLOSING_AUCTION, CONTRACTS, INDICES, LATE_DERIVATIVES, LEDGER_KEY, START, lake_name
from .lake import _EXPIRY_KEY, _PART_KEY, Lake, _duck, _parquet_bytes

ISSUES_KEY, SUMMARY_KEY = "audit/groww/issues.parquet", "audit/groww/summary.json"
SENSEX_FROM = date(2023, 1, 1)                  # Groww has no Sensex rows before this
PRICE, VOLUME, SCALE = 0.001, 0.05, 0.02        # relative differences that count
TICK = 0.05
QUIET_MINUTES = 30                              # a share or future may lack this many minutes for good reason
ISSUES = pa.schema([("dataset", pa.string()), ("series", pa.string()), ("session_date", pa.date32()),
                    ("issue", pa.string()), ("detail", pa.float64())])

# minute of the day in India, and the minute continuous trading ends (futures and options run later since 2026)
MINUTE = "CAST(((CAST(epoch(ts) AS BIGINT) + 19800) % 86400) / 60 AS INTEGER)"


# options files hold no session_date column, so it is the date in India of each bar
SESSION = "DATE '1970-01-01' + CAST((CAST(epoch(ts) AS BIGINT) + 19800) // 86400 AS INTEGER)"


def _end(fno: bool) -> str:
    if not fno:
        return "930"
    return (f"CASE WHEN session_date >= DATE '{LATE_DERIVATIVES}' THEN 945 "
            f"WHEN session_date >= DATE '{CLOSING_AUCTION}' THEN 940 ELSE 930 END")


BAD = "NOT (low > 0 AND high >= greatest(open, close) AND low <= least(open, close) AND volume >= 0)"


def _read(data: bytes, columns: list[str] | None = None) -> pa.Table:
    return pq.read_table(pa.BufferReader(data), columns=columns)


def _bar_days(lake: Lake, keys: list[str], fno: bool) -> list[dict]:
    """One row per session date of one series."""
    parts = [_read(lake.store.get(k), ["ts", "session_date", "open", "high", "low", "close", "volume",
                                       "open_interest"]) for k in keys]
    con = _duck()
    con.register("t", pa.concat_tables(parts))
    return con.execute(f"""
        WITH b AS (SELECT *, {MINUTE} AS m, {_end(fno)} AS e FROM t)
        SELECT session_date AS day,
               count(*) - count(DISTINCT ts) AS duplicates,
               count(*) FILTER ({BAD}) AS bad,
               count(*) FILTER (m < 555 OR m >= e) AS off_session,
               count(DISTINCT m) FILTER (m >= 555 AND m < e) AS minutes,
               any_value(e) AS closes,
               max(high) FILTER (m >= 555 AND m < e) AS high,
               min(low) FILTER (m >= 555 AND m < e) AS low,
               arg_min(open, ts) FILTER (m >= 555 AND m < e) AS open,
               sum(volume) AS volume,
               arg_max(open_interest, ts) AS oi
        FROM b GROUP BY 1 ORDER BY 1""").to_arrow_table().to_pylist()


def _year_files(lake: Lake, prefix: str) -> list[str]:
    return [k for k, _ in lake.store.list(prefix) if k.endswith("/data.parquet")]


class Nse:
    """NSE's end of day files, as far as the audit needs them."""

    def __init__(self, lake: Lake, held: set[str]):
        """`held` are the share names stored: the rest of NSE's list is not needed, only its trading days."""
        self.days: set[date] = set()
        self.stocks: dict[str, dict] = defaultdict(dict)        # lake name -> {day: row}
        self.actions: dict[str, list] = defaultdict(list)       # lake name -> [(day, factor)]
        self.futures: dict[tuple, dict] = defaultdict(dict)     # (symbol, expiry) -> {day: row}
        self.options: dict[tuple, dict] = defaultdict(dict)     # (symbol, expiry) -> {(day, strike, right): row}
        previous: dict[str, float] = {}
        for key in _year_files(lake, "nse/equity/"):
            con = _duck()
            con.register("e", _read(lake.store.get(key), ["session_date", "symbol", "series", "prev_close", "open",
                                                          "high", "low", "close", "volume"]))
            self.days.update(r[0] for r in con.execute("SELECT DISTINCT session_date FROM e").fetchall())
            for day, symbol, prev, o, high, low, close, volume in con.execute(
                    f"""SELECT session_date, symbol, prev_close, open, high, low, close, volume FROM e
                        WHERE series IN ('EQ', 'BE') AND volume > 0 AND session_date >= DATE '{START}'
                        ORDER BY session_date""").fetchall():
                name = lake_name(symbol)
                if name not in held:
                    continue
                before = previous.get(name)
                if before and prev and abs(prev / before - 1) > SCALE:
                    self.actions[name].append((day, prev / before))
                previous[name] = close
                self.stocks[name][day] = (o, high, low, volume)
        for key in _year_files(lake, "nse/fo_index/"):
            t = _read(lake.store.get(key), ["session_date", "instrument", "symbol", "expiry", "option_type", "strike",
                                            "open", "high", "low", "volume", "open_interest"])
            con = _duck()
            con.register("f", t)
            self.days.update(r[0] for r in con.execute("SELECT DISTINCT session_date FROM f").fetchall())
            for day, kind, symbol, expiry, right, strike, o, h, low, vol, oi in con.execute(
                    f"""SELECT session_date, instrument, symbol, expiry, option_type, strike, open, high, low, volume,
                               open_interest
                        FROM f WHERE volume > 0 AND session_date >= DATE '{START}'
                                 AND symbol IN ('NIFTY', 'BANKNIFTY')""").fetchall():
                if kind == "future":
                    self.futures[(symbol, str(expiry))][day] = (o, h, low, vol, oi)
                else:
                    self.options[(symbol, str(expiry))][(day, strike, right[:1])] = (h, low, vol)
        self.last = max(self.days) if self.days else START


class Report:
    def __init__(self):
        self.rows: list[tuple] = []
        self.checked = Counter()
        self.sizes: dict[str, list] = defaultdict(list)     # "dataset/issue/year" -> ours/theirs - 1

    def size(self, dataset: str, issue: str, day: date, apart: float) -> None:
        self.sizes[f"{dataset}/{issue}/{day.year}"].append(apart)

    def add(self, dataset: str, series: str, day, issue: str, detail: float = 1.0) -> None:
        self.rows.append((dataset, series, day, issue, float(detail)))


def _apart(a, b, tolerance: float = PRICE) -> bool:
    return a is not None and b is not None and abs(a - b) > tolerance * max(abs(b), 1e-9)


def _check_series(dataset: str, market: str, symbol: str, days: list[dict], nse: Nse, clock: dict, out: Report,
                  ratios: dict, upto: str | None = None) -> None:
    series = f"{market}/{symbol}"
    have = {d["day"]: d for d in days}
    live = [d["day"] for d in days if d["minutes"]]
    out.checked[f"{dataset}_series"] += 1
    out.checked[f"{dataset}_days"] += len(days)
    theirs = {}
    if dataset == "stocks" and market == "nse":
        theirs = nse.stocks.get(symbol, {})
    elif dataset == "futures" and market == "nse":
        name, _, expiry = symbol.partition("_FUT_")
        theirs = nse.futures.get((name, expiry), {})
    if not live:
        out.add(dataset, series, None, "no_session_bars")
        return
    last = max(live)
    until = max(last, date.fromisoformat(upto)) if upto else last       # the download says it reached `upto`
    if theirs:
        expected = set(theirs)
    else:
        first = START if symbol in ("NIFTY", "BANKNIFTY") else SENSEX_FROM if symbol == "SENSEX" else min(live)
        expected = {d for d in nse.days if first <= d}
    live_days = set(have)                   # an evening only session (Muhurat) is a day we hold
    for day in sorted(expected):
        if day <= until and day not in live_days:
            out.add(dataset, series, day, "missing_day")
    for day, d in have.items():
        if d["duplicates"]:
            out.add(dataset, series, day, "duplicate_bars", d["duplicates"])
        if d["bad"]:
            out.add(dataset, series, day, "bad_bars", d["bad"])
        out.checked[f"{dataset}_off_session_rows"] += d["off_session"]      # kept on purpose, so not a fault
        if not d["minutes"]:
            continue
        if nse.days and day <= nse.last and day not in nse.days:
            out.add(dataset, series, day, "not_an_nse_day")
        full = d["closes"] - 555
        wanted = min(full, clock[day] + d["closes"] - 930) if day in clock else full
        missing = wanted - d["minutes"]
        if missing > (0 if dataset == "indices" else QUIET_MINUTES):
            out.add(dataset, series, day, "missing_minutes", missing)
        row = theirs.get(day)
        if not row:
            continue
        o, high, low, volume = row[:4]
        out.checked[f"{dataset}_days_compared"] += 1
        up = d["high"] / high if high else 1.0
        down = d["low"] / low if low else 1.0
        if abs(up - 1) > SCALE and abs(up / down - 1) < 0.01:        # the whole day is off by one factor
            out.add(dataset, series, day, "price_scale", up)
        else:
            if _apart(d["high"], high):
                out.add(dataset, series, day, "high_mismatch", up - 1)
                out.size(dataset, "high_mismatch", day, up - 1)
            if _apart(d["low"], low):
                out.add(dataset, series, day, "low_mismatch", down - 1)
                out.size(dataset, "low_mismatch", day, down - 1)
        if _apart(d["open"], o):
            out.add(dataset, series, day, "open_mismatch", d["open"] / o - 1 if o else 0)
            if o:
                out.size(dataset, "open_mismatch", day, d["open"] / o - 1)
        if dataset == "stocks" and _apart(d["volume"], volume, VOLUME):
            out.add(dataset, series, day, "volume_mismatch", d["volume"] / volume - 1 if volume else 0)
        if dataset == "futures":                # units are not known for certain, so the ratio is reported
            if volume:
                ratios["futures_volume"].append(d["volume"] / volume)
            if len(row) > 4 and row[4] and d["oi"]:
                ratios["futures_oi"].append(d["oi"] / row[4])
    if dataset == "stocks" and market == "nse":
        for day, factor in nse.actions.get(symbol, []):
            if day <= last:
                out.add(dataset, series, day, "corporate_action", factor)


def _check_expiry(lake: Lake, key: str, market: str, underlying: str, expiry: str, upto: str | None,
                  nse: Nse, out: Report) -> dict:
    """One options file. Returns its totals."""
    series = f"{market}/{underlying}/{expiry}"
    t = _read(lake.store.get(key), ["ts", "strike", "right", "open", "high", "low", "close", "volume"])
    con = _duck()
    con.register("t", t)
    got = con.execute(f"""
        WITH d AS (SELECT *, {SESSION} AS session_date FROM t),
             b AS (SELECT *, {MINUTE} AS m, {_end(True)} AS e FROM d)
        SELECT session_date, strike, "right", count(*) - count(DISTINCT ts), count(*) FILTER ({BAD}),
               count(*) FILTER (m < 555 OR m >= e),
               max(high) FILTER (m >= 555 AND m < e), min(low) FILTER (m >= 555 AND m < e)
        FROM b GROUP BY 1, 2, 3""").fetchall()
    have, per_day = {}, defaultdict(Counter)
    for day, strike, right, duplicates, bad, off, high, low in got:
        have[(day, strike, right)] = (high, low)
        per_day[day].update(duplicate_bars=duplicates, bad_bars=bad)
        out.checked["options_off_session_rows"] += off
    totals = Counter(files=1, rows=t.num_rows, contract_days=len(have))
    newest = max((d for d, _, _ in have), default=None)
    last = date.fromisoformat(upto) if upto else newest
    traded = nse.options.get((underlying, expiry), {}) if market == "nse" else {}
    stored = {(s, r) for _, s, r in have}
    saved = lake.store.get(f"{CONTRACTS}{market}/{underlying}/{expiry}.json")
    listed = None if saved is None else {(float(c.rsplit("-", 2)[-2]), c.rsplit("-", 1)[-1][:1])
                                         for c in json.loads(saved) if c.endswith(("-CE", "-PE"))}
    for (day, strike, right), (high, low, volume) in traded.items():
        if last is None or day > last:
            continue
        totals.update(traded_contract_days=1, traded_volume=int(volume))
        mine = have.get((day, strike, right))
        if mine is None:
            per_day[day].update(contract_missing=1)
            totals.update(missing_contract_days=1, missing_volume=int(volume))
            totals["missing_some_days" if (strike, right) in stored else "missing_never_stored"] += 1
            if listed is not None:
                totals["missing_listed_by_groww" if (strike, right) in listed else "missing_not_listed"] += 1
            out.checked[f"month {day:%Y-%m}"] += 1
            continue
        totals.update(compared=1)
        for name, a, b in (("high_mismatch", mine[0], high), ("low_mismatch", mine[1], low)):
            if a is not None and b and abs(a - b) > max(TICK + 1e-9, PRICE * b):
                per_day[day].update({name: 1})
                totals.update({name: 1})
                out.size("options", name, day, a / b - 1)
    if nse.days:
        for day in {d for d, _, _ in have}:
            if day <= nse.last and day not in nse.days:
                per_day[day].update(not_an_nse_day=1)
        if have:
            first = min(d for d, _, _ in have)
            for day in sorted(nse.days):
                if first < day <= min(last, date.fromisoformat(expiry)) and day not in per_day:
                    out.add("options", series, day, "missing_day")
    for day, counts in per_day.items():
        for issue, n in counts.items():
            if n:
                out.add("options", series, day, issue, n)
    return dict(totals)


def _redate(nse: Nse, have: set[tuple]) -> dict:
    """NSE names a contract by the expiry planned on the day; a holiday moves it a few days earlier.

    An NSE expiry with no file joins the file whose date is at most four days before it."""
    moved = {}
    for underlying, expiry in sorted(nse.options):
        if (underlying, expiry) in have:
            continue
        planned = date.fromisoformat(expiry)
        for back in range(1, 5):
            actual = str(planned - timedelta(days=back))
            if (underlying, actual) in have:
                for key, row in nse.options.pop((underlying, expiry)).items():
                    nse.options[(underlying, actual)].setdefault(key, row)
                moved[f"nse/{underlying}/{expiry}"] = actual
                break
    return moved


def _summary(out: Report, ratios: dict) -> dict:
    by = defaultdict(lambda: {"cases": 0, "series": Counter(), "years": Counter(), "days": Counter()})
    for dataset, series, day, issue, _ in out.rows:
        x = by[f"{dataset}/{issue}"]
        x["cases"] += 1
        x["series"][series] += 1
        x["years"][day.year if day else 0] += 1
        if day:
            x["days"][str(day)] += 1
    faults = {k: {"cases": v["cases"], "series": len(v["series"]), "by_year": dict(sorted(v["years"].items())),
                  "worst": v["series"].most_common(10),
                  "top_dates": v["days"].most_common(10)} for k, v in sorted(by.items())}
    spread = {}
    for name, values in ratios.items():
        values.sort()
        spread[name] = {f"p{p}": round(values[min(len(values) - 1, len(values) * p // 100)], 4)
                        for p in (5, 50, 95)} | {"n": len(values)}
    sizes = {}
    for name, values in sorted(out.sizes.items()):
        each = sorted(abs(v) for v in values)
        wider = sum(v < 0 if "low" in name else v > 0 for v in values)     # ours reaches past the exchange's
        sizes[name] = {"n": len(each), "p50_pct": round(100 * each[len(each) // 2], 3),
                       "p95_pct": round(100 * each[len(each) * 95 // 100], 3),
                       "over_0.5pct": sum(v > 0.005 for v in each), "ours_wider": wider}
    months = {k[6:]: n for k, n in sorted(out.checked.items()) if k.startswith("month ")}
    checked = {k: n for k, n in out.checked.items() if not k.startswith("month ")}
    gone = {series: int(detail) for _, series, _, issue, detail in out.rows if issue == "expiry_missing"}
    return {"checked": checked, "faults": faults, "ratios_ours_over_nse": spread, "mismatch_sizes": sizes,
            "missing_contract_days_by_month": months, "expiries_missing": gone}


def _layout(lake: Lake, listed: list, series: dict, expiries: list) -> dict:
    """How the files are cut, and how long two typical backtest reads take."""
    sizes = {k: s for k, s in listed}
    out = {}
    for name, keys in (("bar", [k for ks in series.values() for k in ks]), ("option", [e[0] for e in expiries])):
        each = sorted(sizes[k] for k in keys)
        if each:
            out[f"{name}_files"] = {"n": len(each), "median_bytes": each[len(each) // 2], "largest_bytes": each[-1]}
    for name, keys in (("nifty_all_years", series.get(("nse", "NIFTY"), [])),
                       ("largest_option_expiry", sorted((e[0] for e in expiries), key=sizes.get)[-1:])):
        if keys:
            start = time.monotonic()
            rows = sum(_read(lake.store.get(k)).num_rows for k in keys)
            out[name] = {"rows": rows, "seconds": round(time.monotonic() - start, 2)}
    return out


def run(lake: Lake, log=print, workers: int = 8) -> dict:
    started = time.monotonic()
    ledger = json.loads(lake.store.get(LEDGER_KEY) or b"{}")
    listed = lake.store.list("")
    keys = {k for k, _ in listed}
    out, ratios = Report(), defaultdict(list)
    log(f"{len(keys):,} files, {sum(s for _, s in listed) / 1e9:.1f} GB stored")
    held = {m["symbol"] for m in (_PART_KEY.match(k) for k, _ in listed) if m}
    nse = Nse(lake, held)
    log(f"NSE files: {len(nse.days):,} trading days up to {nse.last}, {len(nse.stocks):,} shares, "
        f"{len(nse.options):,} option expiries")

    series: dict[tuple, list] = defaultdict(list)
    expiries = []
    for k, _ in listed:
        part = _PART_KEY.match(k)
        if part and part["timeframe"] == "1m" and part["market"] in ("nse", "bse"):
            series[(part["market"], part["symbol"])].append(k)
        found = _EXPIRY_KEY.match(k)
        if found and found["market"] in ("nse", "bse"):
            expiries.append((k, found["market"], found["underlying"], found["expiry"]))
    kinds = {}
    for job in ledger:
        bits = job.split("/")
        if bits[0] in ("indices", "futures", "stocks"):
            kinds[(bits[1], bits[2])] = bits[0]

    def kind(market: str, symbol: str) -> str:
        return kinds.get((market, symbol)) or ("futures" if "_FUT_" in symbol else
                                               "indices" if symbol in INDICES else "stocks")

    clock = {}
    if ("nse", "NIFTY") in series:          # the index trades whenever the market is open, so it sets the day's length
        clock = {d["day"]: d["minutes"] for d in _bar_days(lake, series[("nse", "NIFTY")], False) if d["minutes"]}

    lock, done = threading.Lock(), Counter()
    with ThreadPoolExecutor(workers) as pool:
        jobs = {pool.submit(_bar_days, lake, ks, kind(*s) == "futures"): s for s, ks in series.items()}
        reached = {(x.split("/")[1], x.split("/")[2]): v.get("to") for x, v in ledger.items()
                   if x.split("/")[0] in ("indices", "futures", "stocks")}
        for f in as_completed(jobs):
            market, symbol = jobs[f]
            try:
                _check_series(kind(market, symbol), market, symbol, f.result(), nse, clock, out, ratios,
                              reached.get((market, symbol)))
            except Exception as e:          # one bad file must not lose the audit
                out.add(kind(market, symbol), f"{market}/{symbol}", None, "unreadable")
                log(f"unreadable: {market}/{symbol}: {type(e).__name__}")
            done["series"] += 1
            if done["series"] % 200 == 0:
                log(f"[{done['series']}/{len(series)}] series checked")

    redated = _redate(nse, {(u, e) for _, m, u, e in expiries if m == "nse"})
    options: dict[str, Counter] = defaultdict(Counter)

    def one(item):
        key, market, underlying, expiry = item
        mine = Report()
        upto = (ledger.get(f"options/{market}/{underlying}/{expiry}") or {}).get("to")
        try:
            totals = _check_expiry(lake, key, market, underlying, expiry, upto, nse, mine)
        except Exception as e:
            mine.add("options", f"{market}/{underlying}/{expiry}", None, "unreadable")
            totals = {}
            log(f"unreadable: {key}: {type(e).__name__}")
        with lock:
            out.rows += mine.rows
            out.checked.update(mine.checked)
            for name, values in mine.sizes.items():
                out.sizes[name] += values
            options[f"{market}/{underlying}/{expiry[:4]}"].update(totals)
            done["expiries"] += 1
            if done["expiries"] % 100 == 0:
                log(f"[{done['expiries']}/{len(expiries)}] option expiries checked")

    with ThreadPoolExecutor(max(1, workers // 2)) as pool:     # these files are large
        list(pool.map(one, expiries))

    # expiries NSE traded that have no file at all
    have = {(u, e) for _, m, u, e in expiries if m == "nse"}
    newest = max((x["to"] for x in ledger.values() if x.get("to")), default=str(nse.last))
    for (underlying, expiry), traded in nse.options.items():
        if (underlying, expiry) not in have and expiry <= min(newest, str(nse.last)):
            out.add("options", f"nse/{underlying}/{expiry}", None, "expiry_missing", len(traded))

    empty = Counter()
    stored = {(m, s) for m, s in series}
    files = {(m, u, e) for _, m, u, e in expiries}
    for job, entry in ledger.items():
        bits = job.split("/")
        if entry.get("status") == "empty":
            empty[bits[0]] += 1
        elif entry.get("status") == "done":
            there = tuple(bits[1:4]) in files if bits[0] == "options" else tuple(bits[1:3]) in stored
            if not there:
                out.add(bits[0], job, None, "file_missing")

    totals = Counter()
    for c in options.values():
        totals.update(c)
    summary = _summary(out, ratios) | {
        "nse_last_day": str(nse.last), "empty_jobs": dict(empty), "expiries_redated": redated,
        "options": dict(totals) or {}, "options_by_year": {k: dict(v) for k, v in sorted(options.items())},
        "bytes": {p: sum(s for k, s in listed if k.startswith(p + "/"))
                  for p in ("raw", "bars", "options", "nse", "quality")},
        "layout": _layout(lake, listed, series, expiries),
        "seconds": round(time.monotonic() - started)}
    summary["options"].setdefault("traded_contract_days", 0)
    for name in ("missing_contract_days", "missing_never_stored", "missing_some_days", "missing_listed_by_groww",
                 "missing_not_listed"):
        summary["options"].setdefault(name, 0)
    lake.store.put(ISSUES_KEY, _parquet_bytes(pa.Table.from_pylist(
        [dict(zip(ISSUES.names, r)) for r in out.rows], schema=ISSUES)))
    lake.store.put(SUMMARY_KEY, json.dumps(summary, default=str).encode())
    for part, value in summary.items():
        if part in ("faults", "options_by_year", "mismatch_sizes"):
            for name, x in value.items():
                log(f"{part} {name} {json.dumps(x, default=str, separators=(',', ':'))}")
        else:
            log(f"{part} {json.dumps(value, default=str)}")
    return summary


def main() -> int:
    try:
        run(Lake.from_env())
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
