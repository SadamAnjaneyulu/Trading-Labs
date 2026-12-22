"""Binance bars read on demand. Nothing is stored in the lake; no account or API key is involved.

Two markets look like ordinary lake markets to every reader (charts, backtests, bulk runs, the agent):

  binance        spot pairs, for example BTCUSDT
  binance-perp   USD-M perpetual futures, for example BTCUSDT

Sources, all published by Binance for public market data:

  data.binance.vision       zipped history, one file per month (or day). Used for finished months.
  data-api.binance.vision   the market-data-only REST API, spot only. Used for the current month.

The futures REST API (fapi.binance.com) refuses US addresses, and the engine runs in the US, so perpetuals
are read from the archive alone: their newest bar is from the last published day, normally yesterday (UTC).

Rules: only closed bars are returned. A session is one UTC day. Bars Binance does not have (exchange
outages) stay missing. A whole month or day missing between two that exist is an error, never skipped.
"""
from __future__ import annotations

import io
import json
import os
import tempfile
import threading
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.csv as pacsv
import urllib3

from .lake import BARS_SCHEMA, SAFE, LakeError, validate_bars

ARCHIVE = "https://data.binance.vision/data"
REST = "https://data-api.binance.vision/api/v3/klines"
# market key: (archive folder, first month Binance has)
MARKETS = {"binance": ("spot", date(2017, 7, 1)), "binance-perp": ("futures/um", date(2019, 9, 1))}
SECONDS = {"1s": 1, "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400, "1d": 86400}
PAGE = 1000                     # bars per REST call, Binance's maximum
SMALL = 5 * PAGE                # spot requests up to this many bars skip the archive
MAX_ROWS = 6_000_000            # for a read without a row limit
WORKERS = 8
CACHE_BYTES = 250_000_000       # finished months kept in the temp folder while this server stays warm
COLUMNS = ["open_time", "open", "high", "low", "close", "volume", "close_time", "quote_volume", "trades",
           "taker_base", "taker_quote", "ignore"]
# urllib3 does not pick up a managed runtime's outbound proxy on its own.
_proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
_http = urllib3.proxy_from_url(_proxy, maxsize=WORKERS) if _proxy else urllib3.PoolManager(maxsize=WORKERS)
_timeout = urllib3.Timeout(connect=10, read=30)
_retries = urllib3.Retry(total=3, backoff_factor=0.5, status_forcelist=(500, 502, 503, 504),
                         raise_on_status=False, respect_retry_after_header=False)


def _get(url: str, fields: dict | None = None) -> tuple[int, bytes]:
    try:
        r = _http.request("GET", url, fields=fields, timeout=_timeout, retries=_retries)
    except urllib3.exceptions.HTTPError as e:
        raise LakeError("Binance could not be reached. Try again in a minute.") from e
    if r.status in (418, 429):
        wait = r.headers.get("retry-after")
        raise LakeError(f"Binance's request limit was reached. Try again in {wait + ' seconds' if wait else 'a minute'}.")
    if r.status == 451:
        raise LakeError("Binance refuses requests from this server's location.")
    if r.status not in (200, 400, 404):
        raise LakeError(f"Binance answered with HTTP {r.status}.")
    return r.status, r.data


# ---------------------------------------------------------------- rows to bars
def _table(cols: dict) -> pa.Table:
    t = cols["open_time"]
    if len(t) == 0:
        return BARS_SCHEMA.empty_table()
    # Spot archives switched from milliseconds to microseconds in January 2025; futures stayed on milliseconds.
    us = pc.if_else(pc.greater(t, 10**14), t, pc.multiply(t, 1000))
    ts = us.cast(pa.timestamp("us", tz="UTC"))
    return pa.Table.from_arrays(
        [ts, ts.cast(pa.date32()), *(cols[c] for c in COLUMNS[1:6]), pa.nulls(len(t), pa.float64())], schema=BARS_SCHEMA)


def _from_zip(data: bytes) -> pa.Table:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        raw = z.read(z.namelist()[0])       # raises on a bad checksum
    t = pacsv.read_csv(
        pa.BufferReader(raw),
        # Some futures files start with a header line, others do not.
        read_options=pacsv.ReadOptions(column_names=COLUMNS, skip_rows=0 if raw[:1].isdigit() else 1),
        convert_options=pacsv.ConvertOptions(include_columns=COLUMNS[:6], column_types={
            "open_time": pa.int64(), **{c: pa.float64() for c in COLUMNS[1:6]}}))
    return _table({c: t[c].combine_chunks() for c in COLUMNS[:6]})


# Downloads run in parallel. Making room and writing are one step, or each makes room before any has written.
_CACHE_LOCK = threading.Lock()


def _cached(url: str) -> tuple[int, bytes]:
    folder = Path(tempfile.gettempdir()) / "binance-months"
    path = folder / url.split("/data/", 1)[1].replace("/", "_")
    try:
        return 200, path.read_bytes()
    except OSError:
        pass
    status, data = _get(url)
    if status == 200:
        try:
            with _CACHE_LOCK:
                folder.mkdir(exist_ok=True)
                files = sorted((p.stat().st_mtime, p.stat().st_size, p) for p in folder.glob("*.zip"))
                size = sum(f[1] for f in files) + len(data)
                for _, n, p in files:
                    if size <= CACHE_BYTES:
                        break
                    p.unlink(missing_ok=True)
                    size -= n
                tmp = path.with_suffix(f".{os.getpid()}.{id(data)}.tmp")
                tmp.write_bytes(data)
                tmp.replace(path)
        except OSError:
            pass                            # the cache only saves time
    return status, data


# ---------------------------------------------------------------- sources
def _archive(market: str, symbol: str, tf: str, day: date, monthly: bool) -> pa.Table | None:
    kind, stamp = ("monthly", f"{day:%Y-%m}") if monthly else ("daily", day.isoformat())
    url = f"{ARCHIVE}/{MARKETS[market][0]}/{kind}/klines/{symbol}/{tf}/{symbol}-{tf}-{stamp}.zip"
    status, data = _cached(url) if monthly else _get(url)
    return _from_zip(data) if status == 200 else None


def _rest(symbol: str, tf: str, lo: datetime, hi: datetime, pool: ThreadPoolExecutor) -> pa.Table | None:
    """Spot bars that open in [lo, hi); None when the live API does not list the pair."""
    step = SECONDS[tf] * 1000
    a, b = -(-int(lo.timestamp() * 1000) // step) * step, int(hi.timestamp() * 1000)

    def page(at: int):
        status, data = _get(REST, {"symbol": symbol, "interval": tf, "startTime": str(at),
                                   "endTime": str(min(at + PAGE * step, b) - 1), "limit": str(PAGE)})
        body = json.loads(data)
        if status == 200:
            return body
        if isinstance(body, dict) and body.get("code") == -1121:       # invalid symbol
            return None
        raise LakeError(f"Binance refused the request: {body.get('msg') if isinstance(body, dict) else status}")

    pages = list(pool.map(page, range(a, b, PAGE * step)))
    if any(p is None for p in pages):
        return None
    rows = [r for p in pages for r in p]
    cols = {"open_time": pa.array([r[0] for r in rows], pa.int64())}
    cols |= {c: pa.array([float(r[i]) for r in rows], pa.float64()) for i, c in enumerate(COLUMNS[1:6], 1)}
    return _table(cols)


def _next_month(d: date) -> date:
    return (d.replace(day=28) + timedelta(days=4)).replace(day=1)


def _join(parts: list[tuple[date, pa.Table | None]], what: str) -> pa.Table | None:
    """Put pieces in time order. Missing pieces are fine before the first (not listed yet) and after the last."""
    have = [i for i, (_, t) in enumerate(parts) if t is not None and t.num_rows]
    if not have:
        return None
    holes = [d for d, t in parts[have[0]:have[-1]] if t is None or not t.num_rows]
    if holes:
        raise LakeError(f"Binance's archive has no file for {what} {', '.join(f'{d:%Y-%m-%d}' for d in holes[:3])}. "
                        "Pick dates that do not cross it.")
    return pa.concat_tables([parts[i][1] for i in have])


def read_bars(market: str, symbol: str, timeframe: str, start: str | None, end: str | None,
              limit: int | None = None, now: datetime | None = None) -> pa.Table:
    """Closed bars with start <= ts < end, oldest first; the first `limit` of them when given."""
    now = now or datetime.now(timezone.utc)
    # Not upper-cased here: the desk keys out of sample locks and trial counts by the symbol as written.
    if not SAFE.match(symbol) or symbol != symbol.upper():
        raise LakeError("Binance symbols are written in capitals, for example BTCUSDT")
    if timeframe not in SECONDS or (timeframe == "1s" and market != "binance"):
        raise LakeError(f"Binance has no {timeframe} bars for {market}. Use one of: "
                        f"{', '.join(k for k in SECONDS if k != '1s' or market == 'binance')}")
    if not start:
        raise LakeError("Binance data is read on demand, so give a start date.")
    step = timedelta(seconds=SECONDS[timeframe])
    floor = datetime.combine(MARKETS[market][1], datetime.min.time(), timezone.utc)
    try:
        lo = max(datetime.fromisoformat(start).astimezone(timezone.utc), floor)
        asked = datetime.fromisoformat(end).astimezone(timezone.utc) if end else now
    except OverflowError as e:
        raise LakeError("start or end is out of range") from e
    # A bar is closed once its whole interval has passed, so the last usable open time is now - step.
    closed = now - step + timedelta(microseconds=1)
    hi = min(asked, closed)
    if lo >= hi:
        return BARS_SCHEMA.empty_table()
    expected = (hi - lo) / step
    if limit is None and expected > MAX_ROWS:
        raise LakeError(f"about {expected:,.0f} bars; the limit is {MAX_ROWS:,}. Narrow the dates or use a longer timeframe.")

    with ThreadPoolExecutor(WORKERS) as pool:
        out = None
        if market == "binance" and min(expected, limit or expected) <= SMALL:
            # With a limit, look only as far as that many bars reach. Outages can leave it short, so only trust a full page.
            reach = hi if limit is None or expected <= limit else lo + step * (limit + 1)
            t = _rest(symbol, timeframe, lo, min(reach, hi), pool)
            if t is not None and (reach >= hi or t.num_rows >= limit):
                out = t
        if out is None:
            out = _months(market, symbol, timeframe, lo, hi, limit, now, pool)
    if out is None:
        raise LakeError(f"Binance has no {timeframe} bars for {symbol} on {market} in those dates. "
                        "Check the symbol (for example BTCUSDT) and the dates.")
    keep = pc.and_(pc.greater_equal(out["ts"], pa.scalar(lo, BARS_SCHEMA.field("ts").type)),
                   pc.less(out["ts"], pa.scalar(hi, BARS_SCHEMA.field("ts").type)))
    out = out.filter(keep)
    if limit:
        out = out.slice(0, limit)
    ts = out["ts"].cast(pa.int64()).combine_chunks()
    if len(ts) > 1 and pc.min(pc.subtract(ts[1:], ts[:-1])).as_py() <= 0:
        raise LakeError(f"Binance returned {symbol} bars that repeat or go back in time, so they were not used.")
    return validate_bars(out.combine_chunks())


def _months(market: str, symbol: str, tf: str, lo: datetime, hi: datetime, limit: int | None, now: datetime,
            pool: ThreadPoolExecutor) -> pa.Table | None:
    months, m = [], lo.date().replace(day=1)
    while m < hi.date() or m == hi.date().replace(day=1):
        months.append(m)
        m = _next_month(m)
    this_month = now.date().replace(day=1)
    recent = {this_month, (this_month - timedelta(days=1)).replace(day=1)}      # may not be published yet
    parts: list[tuple[date, pa.Table | None]] = []
    seen, rows = False, 0

    def part_of(month: date) -> pa.Table | None:
        """A month without a monthly file: the live API for spot, daily files for perpetuals."""
        first = datetime.combine(month, datetime.min.time(), timezone.utc)
        a, b = max(first, lo), min(datetime.combine(_next_month(month), datetime.min.time(), timezone.utc), hi)
        if market == "binance":
            t = _rest(symbol, tf, a, b, pool)
            if t is not None:
                return t
        days = [a.date() + timedelta(days=i) for i in range((b - timedelta(microseconds=1)).date().toordinal() - a.date().toordinal() + 1)]
        return _join(list(zip(days, pool.map(lambda d: _archive(market, symbol, tf, d, False), days))), "the day")

    per_month = 31 * 86400 / SECONDS[tf]
    batch = WORKERS if limit is None else max(1, min(WORKERS, int(limit / per_month) + 1))
    for i in range(0, len(months), batch):
        group = months[i:i + batch]
        got = list(pool.map(lambda x: None if x >= this_month else _archive(market, symbol, tf, x, True), group))
        for month, t in zip(group, got):
            if t is None and (seen or month in recent):
                t = part_of(month)
            if t is not None and t.num_rows:
                seen = True
                rows += pc.sum(pc.greater_equal(t["ts"], pa.scalar(lo, t["ts"].type))).as_py()
            parts.append((month, t))
        if limit and rows >= limit:
            break
    return _join(parts, "the month")


def check() -> None:
    """Read real Binance data and compare the sources with each other: python -m engine.binance"""
    import time
    now = datetime.now(timezone.utc)
    this = now.date().replace(day=1)
    past = (this - timedelta(days=40)).replace(day=1)       # a month that is certainly in the archive
    iso = lambda d: datetime.combine(d, datetime.min.time(), timezone.utc).isoformat()

    def timed(label, *a, **k):
        t0 = time.monotonic()
        t = read_bars(*a, **k)
        gaps = 0
        if t.num_rows > 1:
            ts = t["ts"].cast(pa.int64()).combine_chunks()
            gaps = pc.sum(pc.greater(pc.subtract(ts[1:], ts[:-1]), SECONDS[a[2]] * 1_000_000)).as_py()
        print(f"{label}: {t.num_rows:,} bars, {t['ts'][0]} to {t['ts'][-1]}, {gaps} gaps, {time.monotonic() - t0:.1f} s", flush=True)
        return t

    five = iso(date(now.year - 5, now.month, 1))
    timed("spot BTCUSDT 1m, last 5 years", "binance", "BTCUSDT", "1m", five, None)
    timed("same again, files cached", "binance", "BTCUSDT", "1m", five, None)
    perp = timed("perp BTCUSDT 1m, last 5 years", "binance-perp", "BTCUSDT", "1m", five, None)
    timed("spot ETHUSDT 1h, all history", "binance", "ETHUSDT", "1h", iso(date(2015, 1, 1)), None)
    timed("spot SOLUSDT 1d, all history", "binance", "SOLUSDT", "1d", iso(date(2015, 1, 1)), None)
    last = timed("spot BTCUSDT 1m, last 3 hours", "binance", "BTCUSDT", "1m", (now - timedelta(hours=3)).isoformat(), None)
    print(f"spot newest bar closed {(datetime.now(timezone.utc) - last['ts'][-1].as_py()).total_seconds() - 60:.0f} s ago; "
          f"perp newest bar {perp['ts'][-1]}")
    with ThreadPoolExecutor(WORKERS) as pool:
        a = _archive("binance", "BTCUSDT", "5m", past, True)
        lo = datetime.combine(past, datetime.min.time(), timezone.utc)
        b = _rest("BTCUSDT", "5m", lo, datetime.combine(_next_month(past), datetime.min.time(), timezone.utc), pool)
    print(f"archive equals live API for {past:%Y-%m} 5m: {a.combine_chunks().equals(b.combine_chunks())} ({a.num_rows:,} bars)")
    from .backtest import Bars, Execution, run_backtest
    from .lake import Lake
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory() as empty:            # the same path the desk's backtests take
        bars = Lake(empty).resample_bars("binance-perp", "BTCUSDT", "1m", 15, five, None)
    r = run_backtest("ma_cross", {"fast": [10, 20], "slow": [50, 100], "direction": "both", "stop_type": "none", "stop_value": 0,
                                  "target_type": "none", "target_value": 0, "intraday": False},
                     Bars.from_table(bars), Execution(1, 1, 0, 0, "stop_first", 100_000, 365))
    print(f"backtest engine on 5 years of 15m perp bars built from 1m: {r['bars']:,} bars, {r['combinations']} combinations, "
          f"{[x['metrics']['total_trades'] for x in r['rows']]} trades, {time.monotonic() - t0:.1f} s (plumbing check, no costs)")
    from .orderbook import order_book_study
    yesterday = now.date() - timedelta(days=2)
    for days in (30, 120):
        t0 = time.monotonic()
        s = order_book_study("BTCUSDT", yesterday - timedelta(days=days - 1), yesterday)
        print(f"order book study, {days} days to {yesterday}: {s['samples']:,} samples, {len(s['missing_days'])} days missing, "
              f"{s['tests']} tests, |t| needed {s['strict_t']:.2f}, {time.monotonic() - t0:.1f} s")
    for r in s["rows"]:
        c = lambda v, d=3: "n/a" if v is None else f"{v:+.{d}f}"
        print(f"  within {r['band_pct']}%, next {r['horizon_minutes']} min: n {r['n']:,} corr {c(r['corr'])} t {c(r['t'], 1)} "
              f"halves {c(r['first_half'])} {c(r['second_half'])} fifths {' '.join(c(v, 1) for v in r['fifths_bps'] or [])} bps")
    for bad in (("binance", "NOTACOIN"), ("binance-perp", "NOTACOIN")):
        try:
            read_bars(bad[0], bad[1], "1h", iso(this - timedelta(days=60)), None)
            print(f"{bad}: accepted, which is wrong")
        except LakeError as e:
            print(f"{bad}: refused: {e}")


if __name__ == "__main__":
    check()
