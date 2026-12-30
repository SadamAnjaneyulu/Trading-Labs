"""Find and fill the holes in one year of Sensex data: index, futures and options.

  python -m engine.groww_sensex check     count the holes. Writes nothing
  python -m engine.groww_sensex fill      count them, ask Groww, count again

No BSE end of day file is stored, so there is no list of what traded. Instead every strike from 3% below to 3% above
where the index traded in an expiry's last 30 days is asked for by name; a name Groww answers with nothing is kept in
groww/fill_empty.json. Index and futures days with minutes missing are asked for again, and each month's future is asked for by name
if it is not stored or starts late.
The run's log is public: counts, names and dates only.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq

from . import audit
from .dhan_history import OutOfBudget
from .groww_fill import _ask, _clean_rows, _empty, _raw_copy, fetch_strikes
from .groww_history import Clean, GrowwApi, Job, _close_minute
from .lake import _EXPIRY_KEY, _PART_KEY, BARS_SCHEMA, Lake, _duck

SPOT, STEP, AROUND, DAYS = "SENSEX", 100, 0.03, 30
LISTED = 95                                     # a monthly future trades for about three months
STRADDLE_MINUTES = (12 * 60 + 45, 14 * 60 + 45)


def _series(lake: Lake, year: int) -> dict[str, str]:
    """{symbol: file} of the Sensex index and its futures that have bars in the year."""
    out = {}
    for key, _ in lake.store.list("bars/market=bse/"):
        m = _PART_KEY.match(key)
        if m and m["timeframe"] == "1m" and int(m["year"]) == year \
                and (m["symbol"] == SPOT or m["symbol"].startswith(f"{SPOT}_FUT_")):
            out[m["symbol"]] = key
    return out


def _minutes(lake: Lake, key: str) -> dict[date, tuple]:
    """{day: (session minutes, low, high)}"""
    con = _duck()
    con.register("t", audit._read(lake.store.get(key), ["ts", "session_date", "high", "low"]))
    rows = con.execute(f"""WITH b AS (SELECT *, {audit.MINUTE} AS m, {audit._end(True)} AS e FROM t)
                           SELECT session_date, count(DISTINCT m) FILTER (m >= 555 AND m < e), min(low), max(high)
                           FROM b GROUP BY 1""").fetchall()
    return {d: (n, low, high) for d, n, low, high in rows}


def _short_days(symbol: str, days: dict, market_days: set[date], today: date) -> dict[date, int]:
    """{day: minutes missing} for the days that lack any, from the series' first day on."""
    futures = symbol != SPOT
    job = Job("futures" if futures else "indices", "bse", symbol, symbol, "FNO" if futures else "CASH")
    last = today - timedelta(days=1)
    if futures:
        last = min(last, date.fromisoformat(symbol.partition("_FUT_")[2]))
    out = {}
    for day in sorted(market_days | set(days)):
        if min(days) <= day <= last:
            missing = _close_minute(job, day) - 555 - days.get(day, (0,))[0]
            if missing > 0:
                out[day] = missing
    return out


def _near_future(series: dict[str, dict], market_days: set[date], today: date) -> dict:
    """The contract a trader would use each day: the stored one expiring soonest, within five weeks. Far months
    do not trade every minute, so their gaps say little about this one."""
    out = {"days": 0, "days_short": 0, "minutes_missing": 0, "days_without": 0, "worst": {}}
    by_expiry = sorted((date.fromisoformat(s.partition("_FUT_")[2]), days) for s, days in series.items())
    short = {}
    for day in sorted(d for d in market_days if d < today):
        out["days"] += 1
        near = next(((e, days) for e, days in by_expiry if e >= day), None)
        if near is None or (near[0] - day).days > 35:
            out["days_without"] += 1
            continue
        job = Job("futures", "bse", SPOT, SPOT, "FNO")
        missing = _close_minute(job, day) - 555 - near[1].get(day, (0,))[0]
        if missing > 0:
            short[str(day)] = missing
    out["days_short"], out["minutes_missing"] = len(short), sum(short.values())
    out["worst"] = dict(sorted(short.items(), key=lambda kv: -kv[1])[:10])
    return out


def _expiries(lake: Lake, year: int, today: date) -> list[str]:
    found = set()
    for key, _ in lake.store.list("options/market=bse/underlying=SENSEX/"):
        m = _EXPIRY_KEY.match(key)
        if m:
            found.add(m["expiry"])
    for key, _ in lake.store.list("groww/contracts/bse/SENSEX/"):
        found.add(key.rsplit("/", 1)[1].removesuffix(".json"))
    return sorted(e for e in found if e.startswith(str(year)) and e <= str(today + timedelta(days=DAYS)))


def _stored(lake: Lake, expiry: str) -> pa.Table | None:
    data = lake.store.get(f"options/market=bse/underlying={SPOT}/expiry={expiry}/data.parquet")
    return None if data is None else pq.read_table(pa.BufferReader(data), columns=["ts", "strike", "right"])


def _spot(lake: Lake, year: int) -> dict[date, tuple]:
    key = _series(lake, year).get(SPOT)
    if key is None:
        raise RuntimeError(f"no Sensex index bars are stored for {year}")
    return _minutes(lake, key)


def wanted_strikes(lake: Lake, empty: set[str], today: date, year: int) -> dict[tuple[str, str], dict]:
    """{(SENSEX, expiry): {contract name: (the days to ask for, 0)}} of the strikes not stored at all."""
    spot = _spot(lake, year)
    out = {}
    for expiry in _expiries(lake, year, today):
        end = date.fromisoformat(expiry)
        window = [d for d in spot if end - timedelta(days=DAYS - 1) <= d <= min(end, today - timedelta(days=1))]
        if not window:
            continue
        low = min(spot[d][1] for d in window) * (1 - AROUND)
        high = max(spot[d][2] for d in window) * (1 + AROUND)
        t = _stored(lake, expiry)
        have = set() if t is None else set(zip(t["strike"].to_pylist(), t["right"].cast(pa.string()).to_pylist()))
        name_day = end.strftime("%d%b%y")
        missing = {}
        for strike in range(math.ceil(low / STEP) * STEP, math.floor(high / STEP) * STEP + 1, STEP):
            for right in ("C", "P"):
                name = f"BSE-{SPOT}-{name_day}-{strike}-{right}E"
                if (float(strike), right) not in have and name not in empty:
                    missing[name] = (window, 0)
        if missing:
            out[(SPOT, expiry)] = missing
    return out


def check(lake: Lake, today: date, year: int) -> dict:
    market_days = {d for d in audit.Nse(lake, set()).days if d.year == year}
    series = _series(lake, year)
    spot = _spot(lake, year)
    market_days |= set(spot)
    out = {"spot_days_short": 0, "spot_minutes_missing": 0, "futures_days_short": 0, "futures_minutes_missing": 0}
    futures = {}
    for symbol, key in series.items():
        days = _minutes(lake, key)
        if symbol != SPOT:
            futures[symbol] = days
        short = _short_days(symbol, days, market_days, today)
        kind = "spot" if symbol == SPOT else "futures"
        out[f"{kind}_days_short"] += len(short)
        out[f"{kind}_minutes_missing"] += sum(short.values())
    out["near_future"] = _near_future(futures, market_days, today)
    out["future_series"] = {
        s.partition("_FUT_")[2]: {"first": str(min(d)), "last": str(max(d)), "days": len(d),
                                  "median_minutes": sorted(v[0] for v in d.values())[len(d) // 2],
                                  "full_days": sum(v[0] >= 375 for v in d.values())}
        for s, d in sorted(futures.items()) if d}
    money = {}                                  # expiry day -> the strike nearest the index at each time
    key = series[SPOT]
    con = _duck()
    con.register("t", audit._read(lake.store.get(key), ["ts", "session_date", "close"]))
    for minute in STRADDLE_MINUTES:
        for day, close in con.execute(f"""SELECT session_date, arg_max(close, ts) FROM t
                                          WHERE {audit.MINUTE} <= {minute} GROUP BY 1""").fetchall():
            money[(day, minute)] = float(round(close / STEP) * STEP)
    expired = [e for e in _expiries(lake, year, today) if e < str(today)]
    priced, unpriced = 0, []
    for expiry in expired:
        day, t = date.fromisoformat(expiry), _stored(lake, expiry)
        have = set()
        if t is not None:
            con = _duck()
            con.register("o", t)
            have = set(con.execute(f'''SELECT strike, "right", {audit.MINUTE} FROM o
                                       WHERE {audit.SESSION} = DATE '{expiry}' ''').fetchall())
        ok = all((day, m) in money and all(any((money[(day, m)], right, x) in have for x in range(m - 4, m + 1))
                                           for right in ("C", "P"))
                 for m in STRADDLE_MINUTES)     # a price no older than five minutes
        priced += ok
        unpriced += [] if ok else [expiry]
    out |= {"expiries": len(expired), "expiry_days_straddle_priced": priced, "expiry_days_not_priced": unpriced,
            "strikes_missing": sum(len(v) for v in wanted_strikes(lake, _empty(lake), today, year).values())}
    return out


def _future_expiries(lake: Lake, year: int, series: dict[str, str], today: date) -> list[date]:
    """Every stored future's expiry, and for a month that has none the last option expiry in it, which is when
    that month's future ends."""
    stored = {date.fromisoformat(s.partition("_FUT_")[2]) for s in series if s != SPOT}
    last = {}
    for expiry in map(date.fromisoformat, _expiries(lake, year, today)):
        last[expiry.month] = max(expiry, last.get(expiry.month, expiry))
    have = {e.month for e in stored if e.year == year}
    return sorted(stored | {e for month, e in last.items() if month not in have})


def _bar_jobs(lake: Lake, year: int, today: date):
    """(job, file, {day: minutes held}, {day: minutes missing}) for the index and every future of the year. A future
    is asked for from LISTED days before its expiry: a series stored late has no day of its own before it begins."""
    market_days = {d for d in audit.Nse(lake, set()).days if d.year == year} | set(_spot(lake, year))
    series = _series(lake, year)
    spot = _minutes(lake, series[SPOT])
    yield (Job("indices", "bse", SPOT, f"BSE-{SPOT}", "CASH"), series[SPOT], spot,
           _short_days(SPOT, spot, market_days, today))
    for expiry in _future_expiries(lake, year, series, today):
        symbol = f"{SPOT}_FUT_{expiry}"
        key = series.get(symbol, f"bars/market=bse/symbol={symbol}/timeframe=1m/year={year}/data.parquet")
        job = Job("futures", "bse", symbol, f"BSE-{SPOT}-{expiry.strftime('%d%b%y')}-FUT", "FNO")
        days = _minutes(lake, key) if symbol in series else {}
        short = {d: _close_minute(job, d) - 555 - days.get(d, (0,))[0] for d in sorted(market_days)
                 if expiry - timedelta(days=LISTED) <= d <= min(expiry, today - timedelta(days=1))}
        yield job, key, days, {d: n for d, n in short.items() if n > 0}


def fill_bars(lake: Lake, api: GrowwApi, year: int, log=print) -> dict:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    report = {"series_asked": 0, "days_asked": 0, "minutes_added": 0, "refused": 0}
    for job, key, days, short in _bar_jobs(lake, year, api.today):
        if not short:
            continue
        got = _ask(api, job, job.groww, list(short))
        if got is None:
            report["refused"] += 1
            continue
        report["series_asked"] += 1
        report["days_asked"] += len(short)
        raw, clean = _raw_copy(job, stamp, api.today), Clean(job)
        for params, response in got:
            raw.add(params, response)
            clean.add(params, response)
        rows = _clean_rows(clean, ["ts"])
        if rows is None:
            continue
        lake.store.put(raw.key, raw.data())
        lake.write_bars(rows.cast(BARS_SCHEMA), "bse", job.symbol, "1m")
        after = _minutes(lake, key)
        report["minutes_added"] += sum(after.get(d, (0,))[0] - days.get(d, (0,))[0] for d in short)
    log(f"bars: {json.dumps(report)}")
    return report


def fill(lake: Lake, api: GrowwApi, year: int, log=print) -> dict:
    report = {"before": check(lake, api.today, year)}
    log(f"before: {json.dumps(report['before'])}")
    try:
        report["bars"] = fill_bars(lake, api, year, log)
    except OutOfBudget:
        report["bars"] = "out of time"
    empty = _empty(lake)
    report["options"] = fetch_strikes(lake, api, "bse", wanted_strikes(lake, empty, api.today, year), empty, log)
    log(f"options: {json.dumps(report['options'])}")
    report["after"] = check(lake, api.today, year)
    log(f"after: {json.dumps(report['after'])}")
    return report


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("cmd", choices=["check", "fill"])
    ap.add_argument("--year", type=int, default=2026)
    ap.add_argument("--max-minutes", type=float, default=330)
    a = ap.parse_args(argv)
    try:
        lake = Lake.from_env()
        if a.cmd == "check":
            print(json.dumps(check(lake, datetime.now(timezone(timedelta(hours=5, minutes=30))).date(), a.year)))
            return 0
        fill(lake, GrowwApi.from_env(max_minutes=a.max_minutes), a.year)
        lake.build_catalog()
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
