"""A copy of the history that a backtest can read as it is, under clean/. Nothing stored before it is changed.

  python -m engine.clean

clean/bars/...        the same layout as bars/, market hours only (point LAKE_ROOT at <root>/clean to read it)
clean/days.parquet    one row per series and day: what the bars say, what NSE's end of day file says, and flags
                        missing_minutes   session minutes with no bar, against the Nifty index's day
                        differs_from_nse  day open, high or low more than 0.1% from NSE's
                        split_factor      NSE's previous close over the real one, where NSE marks an adjustment
                        price_jump        opened more than 25% down or 90% up on the last close held
Prices are not adjusted: NSE's files mark splits only in older years, and a half adjusted series misleads.
Options are read from options/ as they are; almost none of their bars fall outside market hours.
The run's log is public: counts and names only.
"""
from __future__ import annotations

import json
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import pyarrow as pa

from . import audit
from .groww_history import INDICES, LEDGER_KEY, START, lake_name
from .lake import BARS_SCHEMA, _PART_KEY, Lake, _duck, _parquet_bytes

DAYS_KEY = "clean/days.parquet"
WANTED_INDICES = ("NIFTY", "BANKNIFTY", "SENSEX", "INDIAVIX")
DAYS = pa.schema(
    [("market", pa.string()), ("symbol", pa.string()), ("kind", pa.string()), ("session_date", pa.date32()),
     ("bars", pa.int32()), ("missing_minutes", pa.int32()), ("open", pa.float64()), ("high", pa.float64()),
     ("low", pa.float64()), ("close", pa.float64()), ("volume", pa.float64()), ("nse_open", pa.float64()),
     ("nse_high", pa.float64()), ("nse_low", pa.float64()), ("nse_close", pa.float64()),
     ("nse_volume", pa.float64()), ("differs_from_nse", pa.bool_()), ("split_factor", pa.float64()),
     ("price_jump", pa.bool_())])


def _kinds(lake: Lake) -> dict[tuple, str]:
    """{(market, symbol): kind} of the series the user wants, by what the download ledger says each one is."""
    out = {}
    for job in json.loads(lake.store.get(LEDGER_KEY) or b"{}"):
        kind, market, symbol, *_ = job.split("/")
        if (kind == "stocks" or (kind == "indices" and symbol in WANTED_INDICES)
                or (kind == "futures" and symbol.partition("_FUT_")[0] in INDICES)):
            out[(market, symbol)] = kind
    return out


def _nse_shares(lake: Lake, held: set[str]) -> dict[str, dict]:
    """{lake name: {day: (open, high, low, close, volume, previous close)}}"""
    out: dict[str, dict] = {}
    for key in audit._year_files(lake, "nse/equity/"):
        con = _duck()
        con.register("e", audit._read(lake.store.get(key), ["session_date", "symbol", "series", "prev_close", "open",
                                                             "high", "low", "close", "volume"]))
        for day, symbol, o, h, low, c, v, prev in con.execute(
                f"""SELECT session_date, symbol, open, high, low, close, volume, prev_close FROM e
                    WHERE series IN ('EQ', 'BE') AND volume > 0 AND session_date >= DATE '{START}'""").fetchall():
            name = lake_name(symbol)
            if name in held:
                out.setdefault(name, {})[day] = (o, h, low, c, v, prev)
    return out


def _nse_futures(lake: Lake) -> dict[tuple, dict]:
    """{(underlying, expiry): {day: (open, high, low, close, volume, None)}} for Nifty and Bank Nifty."""
    out: dict[tuple, dict] = {}
    for key in audit._year_files(lake, "nse/fo_index/"):
        con = _duck()
        con.register("f", audit._read(lake.store.get(key), ["session_date", "instrument", "symbol", "expiry", "open",
                                                             "high", "low", "close", "volume"]))
        for day, symbol, expiry, o, h, low, c in con.execute(
                f"""SELECT session_date, symbol, expiry, open, high, low, close FROM f
                    WHERE instrument = 'future' AND volume > 0 AND session_date >= DATE '{START}'
                      AND symbol IN ('NIFTY', 'BANKNIFTY')""").fetchall():
            out.setdefault((symbol, str(expiry)), {})[day] = (o, h, low, c, None, None)
    return out


def _session(data: list[pa.Table], fno: bool) -> pa.Table:
    con = _duck()
    con.register("t", pa.concat_tables(data))
    columns = ", ".join(BARS_SCHEMA.names)
    return con.execute(f"""
        WITH b AS (SELECT *, {audit.MINUTE} AS m, {audit._end(fno)} AS e FROM t)
        SELECT {columns} FROM b WHERE m >= 555 AND m < e ORDER BY ts""").to_arrow_table().cast(BARS_SCHEMA)


def _days(bars: pa.Table) -> list[tuple]:
    con = _duck()
    con.register("t", bars)
    return con.execute("""SELECT session_date, count(*), arg_min(open, ts), max(high), min(low), arg_max(close, ts),
                                 sum(volume) FROM t GROUP BY 1 ORDER BY 1""").fetchall()


def build(lake: Lake, log=print, workers: int = 4) -> dict:
    started = time.monotonic()
    out = Lake(f"{lake.root.rstrip('/')}/clean")
    kinds = _kinds(lake)
    series: dict[tuple, list] = {}
    for key, _ in lake.store.list("bars/"):
        part = _PART_KEY.match(key)
        if part and part["timeframe"] == "1m" and (part["market"], part["symbol"]) in kinds:
            series.setdefault((part["market"], part["symbol"]), []).append(key)
    shares = _nse_shares(lake, {s for m, s in series if kinds[(m, s)] == "stocks"})
    futures = _nse_futures(lake)
    clock = {}
    if ("nse", "NIFTY") in series:
        nifty = _session([audit._read(lake.store.get(k)) for k in series[("nse", "NIFTY")]], False)
        clock = {d[0]: d[1] for d in _days(nifty)}
    log(f"{len(series):,} series to clean")

    def one(item):
        (market, symbol), keys = item
        kind = kinds[(market, symbol)]
        fno = kind == "futures"
        try:
            bars = _session([audit._read(lake.store.get(k), BARS_SCHEMA.names) for k in keys], fno)
            if not bars.num_rows:
                return symbol, 0, []
            out.replace_bars(bars, market, symbol, "1m")
            if kind == "stocks":
                theirs = shares.get(symbol, {})
            elif fno:
                theirs = futures.get(tuple(symbol.split("_FUT_")), {}) if market == "nse" else {}
            else:
                theirs = {}
            rows, last_close = [], None
            for day, n, o, high, low, close, volume in _days(bars):
                closes = 930 if not fno else 945 if str(day) >= str(audit.LATE_DERIVATIVES) else \
                    940 if str(day) >= str(audit.CLOSING_AUCTION) else 930
                wanted = closes - 555
                if day in clock:
                    wanted = min(wanted, clock[day] + closes - 930)
                row = theirs.get(day)
                differs = None if row is None else any(audit._apart(a, b) for a, b in
                                                       ((o, row[0]), (high, row[1]), (low, row[2])))
                split = None
                if row and row[5]:
                    before = max((d for d in theirs if d < day), default=None)
                    if before and abs(row[5] / theirs[before][3] - 1) > audit.SCALE:
                        split = row[5] / theirs[before][3]
                jump = bool(last_close) and not -0.25 <= o / last_close - 1 <= 0.9
                nse = row[:5] if row else (None,) * 5
                rows.append((market, symbol, kind, day, n, max(wanted - n, 0), o, high, low, close, volume, *nse,
                             differs, split, jump))
                last_close = close
            return symbol, bars.num_rows, rows
        except Exception as e:          # one bad file must not lose the others
            log(f"failed: {market}/{symbol}: {type(e).__name__}")
            return symbol, None, []

    every, report = [], {"series": len(series), "failed": 0, "rows": 0, "days": 0}
    with ThreadPoolExecutor(workers) as pool:
        for n, (symbol, count, rows) in enumerate(pool.map(one, sorted(series.items())), 1):
            report["failed"] += count is None
            report["rows"] += count or 0
            every += rows
            if n % 200 == 0:
                log(f"[{n}/{len(series)}] series cleaned")
    every.sort(key=lambda r: (r[0], r[1], r[3]))
    table = pa.Table.from_pylist([dict(zip(DAYS.names, r)) for r in every], schema=DAYS)
    lake.store.put(DAYS_KEY, _parquet_bytes(table))
    report |= {"days": len(every), "days_differing_from_nse": sum(r[16] is True for r in every),
               "days_with_missing_minutes": sum(r[5] > 0 for r in every),
               "splits_marked": sum(r[17] is not None for r in every),
               "price_jumps": sum(r[18] for r in every), "seconds": round(time.monotonic() - started)}
    log(json.dumps(report))
    return report


def main() -> int:
    try:
        return 1 if build(Lake.from_env())["failed"] else 0
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
