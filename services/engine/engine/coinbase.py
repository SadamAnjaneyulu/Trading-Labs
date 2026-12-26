"""Coinbase spot bars into the lake: 1 minute, 1 hour and 1 day, from Coinbase Exchange's public candles. No key.

    python -m engine.coinbase update BTC-USD,ETH-USD          new bars since the last stored one, or the whole history
    python -m engine.coinbase check                           reads real data and compares the timeframes

Stored as market `coinbase`, symbol as Coinbase writes it (`BTC-USD`), timeframes 1m, 1h and 1d. Every other size is
built from these by the lake's resampler. The GitHub Actions workflow "Coinbase history" runs `update` every day.

Source: GET https://api.exchange.coinbase.com/products/<id>/candles, public, at most 300 candles a call, 10 calls a
second per address (Coinbase Exchange docs, read 26 Dec 2026). Each candle is [time, low, high, open, close, volume],
newest first, time is the bar's open in UNIX seconds.

Rules: only closed bars are stored. A session is one UTC day. Coinbase publishes no candle for a minute without
trades, so those minutes stay missing; nothing is filled in. A bar is never changed once stored, so an update only
asks for what comes after the newest stored bar.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import urllib3

from .lake import BARS_SCHEMA, Lake, LakeError, validate_bars

MARKET = "coinbase"
CANDLES = "https://api.exchange.coinbase.com/products/{}/candles"
# The coins the desk follows. BNB is not listed on Coinbase.
PRODUCTS = ("BTC-USD", "ETH-USD", "SOL-USD", "XRP-USD", "DOGE-USD")
GRANULARITY = {"1m": 60, "1h": 3600, "1d": 86400}
PAGE = 300                      # candles per call, Coinbase's maximum
WORKERS = 4
PER_SECOND = 8                  # under the public limit of 10 a second per address
FIRST = date(2015, 1, 1)        # Coinbase Exchange opened in 2015; nothing earlier exists
CHUNK_DAYS = 30                 # 1m bars are fetched and written a month at a time, so a stopped run loses little

_proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
_http = urllib3.proxy_from_url(_proxy, maxsize=WORKERS) if _proxy else urllib3.PoolManager(maxsize=WORKERS)
_timeout = urllib3.Timeout(connect=10, read=30)
_pace = threading.Lock()
_last_call = [0.0]


def _wait_turn() -> None:
    with _pace:
        gap = 1 / PER_SECOND - (time.monotonic() - _last_call[0])
        if gap > 0:
            time.sleep(gap)
        _last_call[0] = time.monotonic()


def _page(product: str, seconds: int, lo: int, hi: int) -> list[list]:
    """Candles that open in [lo, hi), UNIX seconds, at most PAGE of them."""
    fields = {"granularity": str(seconds), "start": str(lo), "end": str(hi - seconds)}
    for attempt in range(6):
        _wait_turn()
        try:
            r = _http.request("GET", CANDLES.format(product), fields=fields, timeout=_timeout,
                              headers={"User-Agent": "trading-labs", "Accept": "application/json"})
        except urllib3.exceptions.HTTPError:
            time.sleep(2 ** attempt)
            continue
        if r.status == 200:
            rows = json.loads(r.data)
            return [row for row in rows if lo <= int(row[0]) < hi]
        if r.status == 404:
            raise LakeError(f"Coinbase has no product called {product}. Write it as Coinbase does, for example BTC-USD.")
        if r.status in (429, 500, 502, 503, 504):
            time.sleep(min(30, 2 ** attempt))
            continue
        raise LakeError(f"Coinbase answered with HTTP {r.status} for {product}.")
    raise LakeError("Coinbase could not be reached after several tries. Run the update again later.")


def _table(rows: list[list]) -> pa.Table:
    if not rows:
        return BARS_SCHEMA.empty_table()
    rows = sorted({int(r[0]): r for r in rows}.values(), key=lambda r: int(r[0]))
    ts = pa.array([int(r[0]) * 1_000_000 for r in rows], pa.int64()).cast(pa.timestamp("us", tz="UTC"))
    col = lambda i: pa.array([float(r[i]) for r in rows], pa.float64())
    # Coinbase's order is low, high, open, close, volume.
    return pa.Table.from_arrays([ts, ts.cast(pa.date32()), col(3), col(2), col(1), col(4), col(5),
                                 pa.nulls(len(rows), pa.float64())], schema=BARS_SCHEMA)


def fetch(product: str, timeframe: str, start: datetime, end: datetime, pool: ThreadPoolExecutor) -> pa.Table:
    """Closed bars of one product that open in [start, end)."""
    seconds = GRANULARITY[timeframe]
    lo = -(-int(start.timestamp()) // seconds) * seconds
    hi = int(end.timestamp()) // seconds * seconds
    pages = list(pool.map(lambda a: _page(product, seconds, a, min(a + PAGE * seconds, hi)), range(lo, hi, PAGE * seconds)))
    return validate_bars(_table([r for p in pages for r in p]))


def _newest(lake: Lake, product: str, timeframe: str) -> datetime | None:
    years = lake.years(MARKET, product, timeframe)
    if not years:
        return None
    t = lake.read_bars(MARKET, product, timeframe, year=years[-1])
    return t["ts"][-1].as_py() if t.num_rows else None


def _listed(product: str, pool: ThreadPoolExecutor, now: datetime) -> datetime:
    """The first day Coinbase has a daily candle for, so a first download does not ask for years of nothing."""
    days = fetch(product, "1d", datetime.combine(FIRST, datetime.min.time(), timezone.utc), now, pool)
    if not days.num_rows:
        raise LakeError(f"Coinbase has no candles for {product}.")
    return days["ts"][0].as_py()


def update(products: list[str], lake: Lake, now: datetime | None = None) -> list[dict]:
    """Add the bars that closed since the newest stored one, for each product and timeframe. Returns counts only."""
    now = now or datetime.now(timezone.utc)
    out = []
    with ThreadPoolExecutor(WORKERS) as pool:
        for product in products:
            listed = None
            for tf, seconds in GRANULARITY.items():
                newest = _newest(lake, product, tf)
                if newest is None:
                    listed = listed or _listed(product, pool, now)
                    start = listed
                else:
                    start = newest + timedelta(seconds=seconds)
                end = datetime.fromtimestamp(int(now.timestamp()) // seconds * seconds, timezone.utc)   # closed bars only
                added, at = 0, start
                step = timedelta(days=CHUNK_DAYS if tf == "1m" else 3650)
                while at < end:
                    b = min(at + step, end)
                    t = fetch(product, tf, at, b, pool)
                    if t.num_rows:
                        lake.write_bars(t, MARKET, product, tf)
                        added += t.num_rows
                    at = b
                    if tf == "1m":
                        print(f"{product} 1m: through {b:%Y-%m-%d}, {added:,} bars added", flush=True)
                row = {"product": product, "timeframe": tf, "from": start.isoformat(), "to": end.isoformat(), "added": added}
                print(json.dumps(row), flush=True)
                out.append(row)
    return out


def check() -> None:
    """Read real Coinbase data and check it against itself: python -m engine.coinbase check"""
    now = datetime.now(timezone.utc)
    day = datetime.combine(now.date() - timedelta(days=3), datetime.min.time(), timezone.utc)
    with ThreadPoolExecutor(WORKERS) as pool:
        t0 = time.monotonic()
        m1 = fetch("BTC-USD", "1m", day, day + timedelta(days=1), pool)
        h1 = fetch("BTC-USD", "1h", day, day + timedelta(days=1), pool)
        d1 = fetch("BTC-USD", "1d", day, day + timedelta(days=1), pool)
        print(f"BTC-USD {day:%Y-%m-%d}: {m1.num_rows} 1m bars, {h1.num_rows} 1h, {d1.num_rows} 1d, {time.monotonic() - t0:.1f} s")
        # The hour and the day must be what the minutes add up to, where no minute is missing.
        hours = m1["ts"].cast(pa.int64()).to_numpy() // 3_600_000_000
        highs, lows = m1["high"].to_numpy(), m1["low"].to_numpy()
        bad = 0
        for i, ts in enumerate(h1["ts"].cast(pa.int64()).to_numpy() // 3_600_000_000):
            inside = hours == ts
            if inside.sum() == 60 and (highs[inside].max() != h1["high"][i].as_py() or lows[inside].min() != h1["low"][i].as_py()):
                bad += 1
        print(f"hours whose high or low differ from their 60 minutes: {bad} of {h1.num_rows}")
        first = _listed("BTC-USD", pool, now)
        print(f"BTC-USD first daily candle: {first:%Y-%m-%d}")
        for p in PRODUCTS:
            print(f"{p} listed {_listed(p, pool, now):%Y-%m-%d}")
        try:
            fetch("NOTACOIN-USD", "1h", day, day + timedelta(days=1), pool)
            print("NOTACOIN-USD: accepted, which is wrong")
        except LakeError as e:
            print(f"NOTACOIN-USD: refused: {e}")


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "update":
        names = sys.argv[2].split(",") if len(sys.argv) > 2 and sys.argv[2] else list(PRODUCTS)
        update([n.strip().upper() for n in names if n.strip()], Lake.from_env())
    elif len(sys.argv) > 1 and sys.argv[1] == "check":
        check()
    else:
        sys.exit("usage: python -m engine.coinbase update [BTC-USD,ETH-USD] | check")
