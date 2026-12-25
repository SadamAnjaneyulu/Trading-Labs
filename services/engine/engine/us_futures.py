"""US index futures bars (ES, NQ, YM, RTY) into the lake: 1 minute, and 1 second where a batch holds it.
See docs/US_FUTURES.md.

The exchange lists a new contract every quarter, so a long history has to be stitched. The rules, which use
nothing from the future:

* a session is the CME Globex day in Chicago time: bars from 17:00 belong to the next date;
* the contract of a session is the one that traded the most in the session before it, never going back to one
  already left, so a roll only happens at a session boundary (the first stored session only sets the volume);
* at a roll the older prices are shifted by the gap between the two contracts at the last minute both traded
  before it, so profit and loss in points carries no jump.

Two series come out per root: `ES` (shifted, for backtests) and `ES_RAW` (prices as traded, for levels and
percentages). Vendor files are kept under raw/us_futures/, so a series can be rebuilt without paying again.

The data is licensed to the desk alone. Logs and the repository are public: nothing here prints a price.
"""
from __future__ import annotations

import base64
import gzip
import http.client
import json
import os
import re
import tempfile
import time
import traceback
import urllib.parse
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.csv as pacsv

from . import us_batch
from .groww_history import _send, check_storage
from .lake import Lake, LakeError, _duck
from .store import StoreError

ROOTS = {"ES": "cme", "NQ": "cme", "YM": "cbot", "RTY": "cme"}      # root: lake market
DEFAULT_ROOTS = ("ES", "NQ", "YM")
SOURCES = ("databento", "massive")                                   # earlier wins where both have a minute
DATABENTO = "https://hist.databento.com/v0"
DATASET = "GLBX.MDP3"
DATABENTO_FIRST = date(2010, 6, 7)
MASSIVE = "https://api.massive.com"
MASSIVE_DAYS = 729                  # the free plan holds two years
MASSIVE_GAP = 12.5                  # five calls a minute
FRONT_DAYS = 130                    # a contract is only ever the front in its last quarter
MAX_COST = 100.0                    # US dollars of Databento credit this downloader may use in all
TICKS = {"ES": 0.25, "NQ": 0.25, "YM": 1.0, "RTY": 0.1}
# The CME Globex day in Chicago time: bars from 17:00 belong to the next date.
SESSION = "CAST(timezone('America/Chicago', ts) + INTERVAL 7 HOUR AS DATE)"
RAW = "raw/us_futures"
_WINDOW = re.compile(r"_(\d{8})_(\d{8})\.(?:csv|json)\.gz$")


class FuturesError(RuntimeError):
    pass


def contract_label(root: str, ticker: str, seen: date) -> str | None:
    """`ESZ6` seen in 2026 is `ESZ2026`. None for spreads and other products."""
    m = re.fullmatch(rf"{root}([HMUZ])(\d{{1,2}})", ticker)
    if not m:
        return None
    month, digits = m[1], m[2]
    if len(digits) == 2:
        return f"{root}{month}{2000 + int(digits)}"
    year = seen.year
    while year % 10 != int(digits):
        year += 1
    return f"{root}{month}{year}"


def _stamp(d: date) -> str:
    return d.strftime("%Y%m%d")


def _windows(store, prefix: str) -> list[tuple[date, date, str]]:
    """(start, end, key) of every saved vendor file under `prefix`."""
    out = []
    for key, _ in store.list(prefix):
        m = _WINDOW.search(key)
        if m:
            out.append((datetime.strptime(m[1], "%Y%m%d").date(), datetime.strptime(m[2], "%Y%m%d").date(), key))
    return sorted(out)


def missing(have: list[tuple[date, date]], start: date, end: date) -> list[tuple[date, date]]:
    """The parts of [start, end) that no saved window covers, cut at each new year."""
    gaps, at = [], start
    for a, b in sorted(have):
        if b <= at or a >= end:
            continue
        if a > at:
            gaps.append((at, a))
        at = max(at, b)
    if at < end:
        gaps.append((at, end))
    out = []
    for a, b in gaps:
        while a < b:
            cut = min(b, date(a.year + 1, 1, 1))
            out.append((a, cut))
            a = cut
    return out


# ---------------------------------------------------------------- Databento
class Databento:
    def __init__(self, key: str, send=_send):
        if not key:
            raise FuturesError("set DATABENTO_API_KEY")
        self._auth = "Basic " + base64.b64encode(f"{key}:".encode()).decode()
        self._send = send

    def _post(self, path: str, form: dict) -> bytes:
        status, _, raw = self._send("POST", f"{DATABENTO}/{path}", {
            "Authorization": self._auth, "Content-Type": "application/x-www-form-urlencoded"},
            urllib.parse.urlencode(form).encode())
        if status not in (200, 206):                    # 206: some symbols only resolved for part of the range
            raise FuturesError(f"Databento refused {path} (HTTP {status}): {raw[:200].decode('utf-8', 'replace')}")
        return raw

    def _query(self, root: str, a: date, b: date) -> dict:
        # The nearest two contracts by expiry: the roll needs both around the switch.
        return {"dataset": DATASET, "symbols": f"{root}.c.0,{root}.c.1", "stype_in": "continuous",
                "schema": "ohlcv-1m", "start": str(a), "end": str(b)}

    def cost(self, root: str, a: date, b: date) -> float:
        return float(json.loads(self._post("metadata.get_cost", self._query(root, a, b))))

    def bars(self, root: str, a: date, b: date) -> bytes:
        return self._post("timeseries.get_range", {
            **self._query(root, a, b), "encoding": "csv", "pretty_px": "true", "pretty_ts": "true"})

    def symbols(self, ids: list[int], a: date, b: date) -> dict:
        out = json.loads(self._post("symbology.resolve", {
            "dataset": DATASET, "symbols": ",".join(map(str, ids)), "stype_in": "instrument_id",
            "stype_out": "raw_symbol", "start_date": str(a), "end_date": str(b)}))
        return out.get("result") or {}


def _csv(data: bytes) -> pa.Table:
    types = {"ts_event": pa.string(), "instrument_id": pa.int64(), "open": pa.float64(), "high": pa.float64(),
             "low": pa.float64(), "close": pa.float64(), "volume": pa.float64()}
    if not data.strip():
        return pa.table({c: pa.array([], t) for c, t in types.items()})
    return pacsv.read_csv(pa.BufferReader(data), convert_options=pacsv.ConvertOptions(
        column_types=types, include_columns=list(types)))


def _databento_plan(lake: Lake, roots, start: date, end: date) -> list[tuple[str, date, date]]:
    return [(root, a, b) for root in roots for a, b in missing(
        [(x, y) for x, y, _ in _windows(lake.store, f"{RAW}/databento/{root}/")], max(start, DATABENTO_FIRST), end)]


def _spent(lake: Lake) -> float:
    saved = lake.store.get(f"{RAW}/databento/spend.json")
    return float(json.loads(saved)["spent_usd"]) if saved else 0.0


def databento_download(lake: Lake, api: Databento, roots, start: date, end: date, max_cost: float = MAX_COST,
                       quote_only: bool = False, log=print) -> dict:
    """Quote every missing window first; download only if the total, with what was spent before, stays under the cap."""
    plan = [(root, a, b, api.cost(root, a, b)) for root, a, b in _databento_plan(lake, roots, start, end)]
    spent, total = _spent(lake), sum(q for *_, q in plan)
    for root, a, b, q in plan:
        log(f"{root} {a} to {b}: ${q:.2f}")
    log(f"quoted ${total:.2f}; spent before ${spent:.2f}; cap ${max_cost:.2f}")
    out = {"windows": len(plan), "quoted_usd": round(total, 2), "spent_before_usd": round(spent, 2)}
    if quote_only:
        return out
    if spent + total > max_cost:
        raise FuturesError(f"${spent + total:.2f} would pass the cap of ${max_cost:.2f}; nothing was downloaded. "
                           "Choose fewer roots or a later start, or raise --max-cost.")
    for root, a, b, q in plan:
        spent += q                                      # counted before the request, so a failure never undercounts
        lake.store.put(f"{RAW}/databento/spend.json", json.dumps({"spent_usd": round(spent, 4)}).encode())
        data = api.bars(root, a, b)
        lake.store.put(f"{RAW}/databento/{root}/bars_{_stamp(a)}_{_stamp(b)}.csv.gz", gzip.compress(data, 6))
        log(f"saved {root} {a} to {b}")
    for root in roots:                                  # names of the contracts: free, and retried if it failed
        for a, b, key in _windows(lake.store, f"{RAW}/databento/{root}/"):
            names = key.removesuffix(".csv.gz") + ".symbols.json"
            if lake.store.get(names) is None:
                ids = sorted(set(_csv(gzip.decompress(lake.store.get(key)))["instrument_id"].to_pylist()))
                lake.store.put(names, json.dumps(api.symbols(ids, a, b) if ids else {}).encode())
    return out


def _databento_tables(lake: Lake, root: str) -> list[tuple[date, date, pa.Table]]:
    out = []
    for a, b, key in _windows(lake.store, f"{RAW}/databento/{root}/"):
        t = _csv(gzip.decompress(lake.store.get(key)))
        saved = lake.store.get(key.removesuffix(".csv.gz") + ".symbols.json")
        if saved is None:
            raise FuturesError(f"the contract names for {root} {a} to {b} are missing; run download again")
        labels = {}
        for ident, spans in json.loads(saved).items():
            for span in spans:
                labels[int(ident)] = contract_label(root, span["s"], date.fromisoformat(span["d0"]))
        unknown = set(t["instrument_id"].to_pylist()) - set(labels)
        if unknown:
            raise FuturesError(f"{len(unknown)} instruments of {root} {a} to {b} have no contract name")
        out.append((a, b, pa.table({
            "contract": pa.array([labels[i] for i in t["instrument_id"].to_pylist()], pa.string()),
            "ts": t["ts_event"], **{c: t[c] for c in ("open", "high", "low", "close", "volume")}})))
    return out


# ---------------------------------------------------------------- Massive
class Massive:
    def __init__(self, key: str, send=_send, sleep=time.sleep, gap: float = MASSIVE_GAP):
        if not key:
            raise FuturesError("set MASSIVE_API_KEY")
        self._key, self._send, self._sleep, self._gap, self._calls = key, send, sleep, gap, 0

    def pages(self, path: str, params: dict):
        url = f"{MASSIVE}{path}?{urllib.parse.urlencode(params)}"
        while url:
            if not url.startswith(MASSIVE + "/"):       # the key goes to Massive only
                raise FuturesError("Massive sent a next page address on another host")
            for attempt in range(4):
                if self._calls:
                    self._sleep(self._gap)
                self._calls += 1
                try:
                    status, _, raw = self._send("GET", url, {"Authorization": f"Bearer {self._key}"}, None)
                except (OSError, http.client.HTTPException) as e:       # timeouts and resets: ask again
                    status, raw = 599, type(e).__name__.encode()
                if status != 429 and status < 500:
                    break
            if status != 200:
                raise FuturesError(f"Massive refused {path} (HTTP {status}): {raw[:200].decode('utf-8', 'replace')}")
            out = json.loads(raw)
            yield out.get("results") or []
            url = out.get("next_url")

    def contracts(self, root: str, start: date, end: date) -> list[tuple[date, str, str]]:
        """(last trade date, label, ticker) of the outright contracts tradeable at any time in [start, end)."""
        out, day = set(), start
        while True:
            for page in self.pages("/futures/v1/contracts", {
                    "product_code": root, "date": str(day), "active": "true", "limit": 1000}):
                for r in page:
                    last = date.fromisoformat(r["last_trade_date"])
                    label = contract_label(root, r["ticker"], last)
                    if label:
                        out.add((last, label, r["ticker"]))
            if day >= end - timedelta(days=1):
                return sorted(out)
            day = min(end - timedelta(days=1), day + timedelta(days=60))


def massive_download(lake: Lake, api: Massive, roots, start: date, end: date, log=print) -> dict:
    saved = 0
    for root in roots:
        folder = f"{RAW}/massive/{root}/"
        for last, label, ticker in api.contracts(root, start, end):
            a, b = max(start, last - timedelta(days=FRONT_DAYS)), min(end, last + timedelta(days=1))
            have = [(p, q) for p, q, key in _windows(lake.store, folder) if key.startswith(f"{folder}{label}_")]
            for x, y in missing(have, a, b):
                rows = [[r["window_start"], r["open"], r["high"], r["low"], r["close"], r.get("volume") or 0]
                        for page in api.pages(f"/futures/v1/aggs/{ticker}", {
                            "resolution": "1min", "window_start.gte": str(x), "window_start.lt": str(y),
                            "limit": 50000}) for r in page]
                lake.store.put(f"{folder}{label}_{_stamp(x)}_{_stamp(y)}.json.gz",
                               gzip.compress(json.dumps(rows).encode(), 6))
                saved += 1
                log(f"saved {label} {x} to {y}: {len(rows)} minutes")
    return {"windows": saved}


def _massive_tables(lake: Lake, root: str) -> list[tuple[date, date, pa.Table]]:
    out = []
    for a, b, key in _windows(lake.store, f"{RAW}/massive/{root}/"):
        rows = json.loads(gzip.decompress(lake.store.get(key)))
        label = key.rsplit("/", 1)[1].split("_")[0]
        cols = list(zip(*rows)) if rows else [()] * 6
        ts = pa.array(cols[0], pa.int64()).cast(pa.timestamp("ns", tz="UTC"))
        out.append((a, b, pa.table({
            "contract": pa.array([label] * len(rows), pa.string()),
            "ts": pc.strftime(ts.cast(pa.timestamp("us", tz="UTC"), safe=False), format="%Y-%m-%dT%H:%M:%SZ"),
            **{c: pa.array(cols[i], pa.float64()) for i, c in enumerate(("open", "high", "low", "close", "volume"), 1)}})))
    return out


# ---------------------------------------------------------------- continuous series
def roll_schedule(sessions: list[date], volume: dict[date, dict[str, float]]) -> list[tuple[date, str, bool]]:
    """(session, contract, forced) for every session after the first.

    The contract is the one with the most volume in the session before, among those not already left. It only
    changes when that contract traded more than the current one; `forced` marks a change made because the current
    contract had no bars at all in the session.
    """
    out: list[tuple[date, str, bool]] = []
    current, left = None, set()
    for before, today in zip(sessions, sessions[1:]):
        trading = [c for c in volume[today] if c not in left]
        if not trading:
            raise FuturesError(f"{today}: only contracts that were already rolled out of have bars")
        best = max(sorted(trading), key=lambda c: volume[before].get(c, 0))
        forced = current is not None and current not in volume[today]
        if current is None:
            current = best
        elif forced or volume[before].get(best, 0) > volume[before].get(current, 0):
            left.add(current)
            current = best
        out.append((today, current, forced))
    return out


def continuous(bars: pa.Table, start: date, end: date) -> tuple[pa.Table, pa.Table, dict]:
    """(shifted bars, bars as traded, report) from one root's per contract minute bars.

    `bars` has contract, ts (ISO UTC text), open, high, low, close, volume and priority. Only sessions strictly
    between `start` and `end` are used: the first and last calendar day of a download hold part sessions.
    """
    return _continuous(bars, start, end)[:3]


def _continuous(bars: pa.Table, start: date, end: date) -> tuple[pa.Table, pa.Table, dict, pa.Table]:
    """continuous(), plus the (session_date, contract, shift) table it used."""
    con = _duck()
    con.execute("SET TimeZone = 'UTC'")
    con.register("vendor", bars)
    con.execute("""
        CREATE OR REPLACE TEMP TABLE m AS
        SELECT contract, ts, """ + SESSION + """ AS session_date, open, high, low, close, volume
        FROM (SELECT * EXCLUDE (ts), CAST(ts AS TIMESTAMPTZ) AS ts FROM vendor)
        QUALIFY row_number() OVER (PARTITION BY contract, ts ORDER BY priority) = 1""")
    con.execute("DELETE FROM m WHERE session_date <= ? OR session_date >= ?", [start, end])
    volume: dict[date, dict[str, float]] = {}
    for d, c, v in con.execute("SELECT session_date, contract, sum(volume) FROM m GROUP BY ALL").fetchall():
        volume.setdefault(d, {})[c] = float(v)
    sessions = sorted(volume)
    if len(sessions) < 2:
        raise FuturesError("fewer than two whole sessions")
    schedule = roll_schedule(sessions, volume)

    rolls = []
    for (_, old, _), (day, new, forced) in zip(schedule, schedule[1:]):
        if old == new:
            continue
        both = con.execute("""
            SELECT a.close, b.close FROM m a JOIN m b ON a.ts = b.ts
            WHERE a.contract = ? AND b.contract = ? AND a.session_date < ? AND a.session_date >= ?
            ORDER BY a.ts DESC LIMIT 1""", [old, new, day, day - timedelta(days=10)]).fetchall()
        if not both:
            raise FuturesError(f"{day}: {old} and {new} never traded in the same minute in the 10 days before the roll")
        rolls.append({"session": str(day), "from": old, "to": new, "gap": round(both[0][1] - both[0][0], 6), "forced": forced})

    shift, total, i = [], 0.0, len(rolls) - 1
    for day, contract, _ in reversed(schedule):
        while i >= 0 and date.fromisoformat(rolls[i]["session"]) > day:
            total += rolls[i]["gap"]
            i -= 1
        shift.append((day, contract, round(total, 6)))
    front = pa.table({
        "session_date": pa.array([s[0] for s in shift], pa.date32()),
        "contract": pa.array([s[1] for s in shift], pa.string()),
        "shift": pa.array([s[2] for s in shift], pa.float64())})
    con.register("front", front)

    def series(plus: str) -> pa.Table:
        prices = ", ".join(f"round(m.{c}{plus}, 6) AS {c}" for c in ("open", "high", "low", "close"))
        return con.execute(f"""
            SELECT m.ts, m.session_date, {prices}, m.volume, CAST(NULL AS DOUBLE) AS open_interest
            FROM m JOIN front f ON m.session_date = f.session_date AND m.contract = f.contract
            ORDER BY m.ts""").to_arrow_table()

    adjusted, traded = series(" + f.shift"), series("")
    minutes = con.execute("""SELECT m.session_date, count(*) FROM m JOIN front f
                             ON m.session_date = f.session_date AND m.contract = f.contract GROUP BY 1""").fetchall()
    stored = {d for d, _ in minutes}
    days = (sessions[-1] - sessions[1]).days + 1
    weekdays = [sessions[1] + timedelta(days=n) for n in range(days)]
    report = {
        "first": str(schedule[0][0]), "last": str(schedule[-1][0]), "sessions": len(schedule), "rows": adjusted.num_rows,
        "rolls": rolls,
        "short_sessions": sorted(str(d) for d, n in minutes if n < 600),        # holidays, or holes in the data
        "missing_weekdays": [str(d) for d in weekdays if d.weekday() < 5 and d not in stored],
    }
    con.close()
    return adjusted, traded, report, front


def _minutes(files: list[str]) -> pa.Table:
    """One minute bars per contract from a batch's one second parts, in the shape continuous() takes."""
    con = _duck()
    con.execute("SET TimeZone = 'UTC'")
    out = con.execute("""
        SELECT contract, strftime(minute, '%Y-%m-%dT%H:%M:%SZ') AS ts, open, high, low, close, volume
        FROM (SELECT contract, date_trunc('minute', ts) AS minute, arg_min(open, ts) AS open, max(high) AS high,
                     min(low) AS low, arg_max(close, ts) AS close, sum(volume) AS volume
              FROM read_parquet(?) GROUP BY contract, minute)""", [files]).to_arrow_table()
    con.close()
    return out


def _seconds(files: list[str], front: pa.Table, shifted: bool, tick: float, seen: dict):
    """One table per session year of the front contract's one second bars. `seen` gets totals for the checks."""
    con = _duck()
    con.execute("SET TimeZone = 'UTC'")
    con.register("front", front)
    prices = ", ".join(f"round(s.{c} + f.shift, 6) AS {c}" if shifted else f"s.{c}" for c in us_batch.PRICES)
    seen.update(rows=0, minutes=0, volume=0.0, off_tick=0, sessions=set())
    for year in sorted({d.year for d in front["session_date"].to_pylist()}):
        t = con.execute(f"""
            SELECT s.ts, s.session_date, {prices}, s.volume, CAST(NULL AS DOUBLE) AS open_interest
            FROM (SELECT *, {SESSION} AS session_date FROM read_parquet(?)
                  WHERE ts >= CAST(? AS TIMESTAMPTZ) AND ts < CAST(? AS TIMESTAMPTZ)) s
            JOIN front f ON s.session_date = f.session_date AND s.contract = f.contract
            WHERE year(s.session_date) = ? ORDER BY s.ts""",
            [files, f"{year - 1}-12-30", f"{year + 1}-01-02", year]).to_arrow_table()
        if not t.num_rows:
            continue
        con.register("part", t)
        off = " OR ".join(f"abs({c} / {tick} - round({c} / {tick})) > 1e-6" for c in us_batch.PRICES)
        rows, distinct, minutes, volume, off_tick = con.execute(f"""
            SELECT count(*), count(DISTINCT ts), count(DISTINCT date_trunc('minute', ts)), sum(volume),
                   count(*) FILTER (WHERE {off}) FROM part""").fetchall()[0]
        if rows != distinct:
            raise FuturesError(f"{year}: {rows - distinct} one second bars repeat a time")
        seen["rows"] += rows
        seen["minutes"] += minutes
        seen["volume"] += volume
        seen["off_tick"] += 0 if shifted else off_tick
        seen["sessions"].update(con.execute("SELECT DISTINCT session_date FROM part").to_arrow_table()["session_date"].to_pylist())
        con.unregister("part")
        yield t
    con.close()


def build(lake: Lake, roots, log=print) -> dict:
    """Rebuild each root's series from every saved vendor file. History shifts at each roll, so all are replaced.

    Sources, the earlier winning where two have the same minute: hand uploaded one second batches, Databento
    downloads, Massive downloads. One second series come from the batches only, on the same roll calendar.
    """
    with tempfile.TemporaryDirectory() as work:
        batches = us_batch.read(lake.store, roots, RAW, DATASET, Path(work), contract_label, log)
        return {root: _build_root(lake, root, batches.get(root), log) for root in roots}


def _build_root(lake: Lake, root: str, batch: dict | None, log) -> dict:
    tables, edges = [], []

    def add(priority: int, a: date, b: date, t: pa.Table) -> None:
        tables.append(t.append_column("priority", pa.array([priority] * t.num_rows, pa.int8())))
        edges.append((a, b))

    if batch:
        minutes = _minutes(batch["files"])
        for n, (a, b) in enumerate(batch["edges"]):
            add(0, a, b, minutes if n == 0 else minutes.slice(0, 0))
    saved = 0
    for priority, load in enumerate((_databento_tables, _massive_tables), 1):
        for a, b, t in load(lake, root):
            add(priority, a, b, t)
            saved += 1
    if not tables:
        raise FuturesError(f"nothing is saved for {root}; download it or upload a batch first")
    start, end = min(a for a, _ in edges), max(b for _, b in edges)
    adjusted, traded, report, front = _continuous(pa.concat_tables(tables, promote_options="permissive"), start, end)
    del tables
    market = ROOTS[root]
    lake.replace_bars(adjusted, market, root, "1m")
    lake.replace_bars(traded, market, f"{root}_RAW", "1m")
    out = {"market": market, "first": report["first"], "last": report["last"],
           "sessions": report["sessions"], "rows": report["rows"], "rolls": len(report["rolls"]),
           "forced_rolls": sum(r["forced"] for r in report["rolls"]),
           "short_sessions": len(report["short_sessions"]), "missing_weekdays": len(report["missing_weekdays"])}
    if batch:
        seen: dict = {}
        for name, shifted in ((f"{root}_RAW", False), (root, True)):
            totals: dict = {}
            lake.replace_bars_in_parts(_seconds(batch["files"], front, shifted, TICKS[root], totals), market, name, "1s")
            seen = seen or totals
        if not saved:                                   # with one source, 1s and 1m must be the same trades
            con = _duck()
            con.register("m", traded)
            con.register("s", pa.table({"session_date": pa.array(sorted(seen["sessions"]), pa.date32())}))
            bars, volume = con.execute("SELECT count(*), sum(volume) FROM m WHERE session_date IN (SELECT * FROM s)").fetchall()[0]
            con.close()
            if (bars, volume) != (seen["minutes"], seen["volume"]) or bars != traded.num_rows:
                raise FuturesError(f"{root}: the 1 second and 1 minute series disagree "
                                   f"({seen['minutes']} and {bars} minutes of {traded.num_rows})")
        flagged = {d: c for d, c in batch["flagged_days"].items() if report["first"] <= d <= report["last"]}
        report.update(batches=batch["zips"], vendor_flagged_days=flagged,
                      one_second={"rows": seen["rows"], "sessions": len(seen["sessions"]), "off_tick_bars": seen["off_tick"]})
        out.update(rows_1s=seen["rows"], off_tick_bars=seen["off_tick"], vendor_flagged_days=flagged)
    lake.store.put(f"{RAW}/{root}_build.json", json.dumps(report, indent=1).encode())
    log(f"{root}: {json.dumps(out)}")
    log(f"{root} rolls: " + (", ".join(f"{r['session']} {r['to']}" for r in report["rolls"]) or "none"))
    for name in ("short_sessions", "missing_weekdays"):           # dates only, to check against the holiday calendar
        log(f"{root} {name}: {' '.join(report[name]) or 'none'}")
    return out


# ---------------------------------------------------------------- command line
def main(argv: list[str] | None = None, send=_send) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="python -m engine.us_futures", description="US index futures minute bars to the lake")
    ap.add_argument("cmd", choices=("check-storage", "plan", "download", "build"))
    ap.add_argument("--source", choices=SOURCES, default="databento")
    ap.add_argument("--roots", default=",".join(DEFAULT_ROOTS), help="some of " + ",".join(ROOTS))
    ap.add_argument("--start", type=date.fromisoformat, help="default: as far back as the source goes")
    ap.add_argument("--end", type=date.fromisoformat, help="first day left out; default: yesterday (UTC)")
    ap.add_argument("--max-cost", type=float, default=MAX_COST, help="US dollars of Databento credit, in all")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "check-storage":
            print(json.dumps(check_storage(Lake.from_env()), indent=2))
            return 0
        roots = [r.strip().upper() for r in a.roots.split(",") if r.strip()]
        if not roots or set(roots) - set(ROOTS):
            raise FuturesError(f"roots must be some of {', '.join(ROOTS)}")
        lake = Lake.from_env()
        if a.cmd != "build":
            end = a.end or datetime.now(timezone.utc).date() - timedelta(days=1)
            start = a.start or (DATABENTO_FIRST if a.source == "databento" else end - timedelta(days=MASSIVE_DAYS))
            if start >= end:
                raise FuturesError("the start date is not before the end date")
            if a.source == "databento":
                api = Databento(os.environ.get("DATABENTO_API_KEY", "").strip(), send)
                databento_download(lake, api, roots, start, end, a.max_cost, quote_only=a.cmd == "plan")
            else:
                api = Massive(os.environ.get("MASSIVE_API_KEY", "").strip(), send)
                if a.cmd == "plan":
                    for root in roots:
                        print(f"{root}: {len(api.contracts(root, start, end))} contracts from {start} to {end}, free")
                else:
                    massive_download(lake, api, roots, start, end)
            if a.cmd == "plan":
                return 0
        build(lake, roots)
        return 0
    except (FuturesError, LakeError, StoreError) as e:
        print(f"error: {e}")
        return 1
    except Exception as e:          # a parser's own message can quote a data row, and the log is public
        at = traceback.extract_tb(e.__traceback__)[-1]
        print(f"error: {type(e).__name__} at {os.path.basename(at.filename)}:{at.lineno}; message withheld")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
