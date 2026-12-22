"""Does the lean of Binance's futures order book say anything about the next move? Read on demand, nothing stored.

Binance publishes no full level 2 history for free. What it does publish, for USD-M futures since 2023-01-01,
is the total size waiting within 1% to 5% of the price (0.2% too in newer files), about every 30 seconds, in
daily files. This module samples that every 5 minutes, takes the lean (bids - asks) / (bids + asks) in each
band, and compares it with the return of the perpetual afterwards.

Timing: the lean at time g is the last snapshot at or before g, at most 90 s old. The return starts at g, from
the close of the 5 minute bar that ends at g. Nothing after the last requested day is read.
"""
from __future__ import annotations

import io
import math
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from statistics import NormalDist

import numpy as np
import pyarrow as pa
import pyarrow.csv as pacsv

from . import binance
from .lake import SAFE, LakeError

FIRST = date(2023, 1, 1)
MAX_DAYS = 120
STEP = 300                          # seconds between samples
MAX_AGE = 90                        # seconds a snapshot may be old
HORIZONS = (5, 15, 60, 240)         # minutes
MIN_INDEPENDENT = 30


def _day(symbol: str, day: date) -> tuple[np.ndarray, dict[float, np.ndarray]] | None:
    """Lean per band at every 5 minutes after `day` starts, up to and including the next midnight."""
    status, data = binance._cached(f"{binance.ARCHIVE}/futures/um/daily/bookDepth/{symbol}/{symbol}-bookDepth-{day}.zip")
    if status != 200:
        return None
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        t = pacsv.read_csv(pa.BufferReader(z.read(z.namelist()[0])), convert_options=pacsv.ConvertOptions(
            include_columns=["timestamp", "percentage", "depth"],
            column_types={"timestamp": pa.timestamp("s"), "percentage": pa.float64(), "depth": pa.float64()}))
    if not t.num_rows:
        return None
    ts = t["timestamp"].cast(pa.int64()).to_numpy()
    pct, depth = t["percentage"].to_numpy(), t["depth"].to_numpy()
    start = int(datetime(day.year, day.month, day.day, tzinfo=timezone.utc).timestamp())
    grid = start + STEP * np.arange(1, 86400 // STEP + 1)
    times, row = np.unique(ts, return_inverse=True)
    i = np.searchsorted(times, grid, side="right") - 1
    usable = (i >= 0) & (grid - times[np.maximum(i, 0)] <= MAX_AGE)
    out = {}
    for band in np.unique(np.round(np.abs(pct), 2)):
        bid, ask = np.full(len(times), np.nan), np.full(len(times), np.nan)
        for side, sign in ((bid, -1), (ask, 1)):
            m = np.isclose(pct, sign * band)
            side[row[m]] = depth[m]
        with np.errstate(invalid="ignore", divide="ignore"):
            lean = (bid - ask) / (bid + ask)
        out[float(band)] = np.where(usable, lean[np.maximum(i, 0)], np.nan)
    return grid, out


def _ranks(v: np.ndarray) -> np.ndarray:
    _, inverse, count = np.unique(v, return_inverse=True, return_counts=True)
    return (np.cumsum(count) - (count + 1) / 2)[inverse]


def _corr(x: np.ndarray, y: np.ndarray) -> float | None:
    if len(x) < 3 or np.ptp(x) == 0 or np.ptp(y) == 0:
        return None
    return float(np.corrcoef(_ranks(x), _ranks(y))[0, 1])


def _cell(band: float, minutes: int, grid: np.ndarray, lean: np.ndarray, price: np.ndarray) -> dict:
    k = minutes * 60 // STEP
    later = np.full(len(price), np.nan)
    later[:-k] = price[k:]
    ret = (later / price - 1) * 1e4
    ok = np.isfinite(lean) & np.isfinite(ret)
    x, y, when = lean[ok], ret[ok], grid[ok]
    n, independent = len(x), len(x) // k            # overlapping returns are not separate evidence
    row = {"band_pct": band, "horizon_minutes": minutes, "n": n, "independent": independent,
           "corr": None, "t": None, "first_half": None, "second_half": None, "fifths_bps": None}
    if independent < MIN_INDEPENDENT:
        return row
    c = _corr(x, y)
    half = when <= (when[0] + when[-1]) / 2
    fifth = np.minimum((_ranks(x) * 5 / n).astype(int), 4)
    return row | {
        "corr": c, "t": None if c is None or abs(c) >= 1 else c * math.sqrt((independent - 2) / (1 - c * c)),
        "first_half": _corr(x[half], y[half]), "second_half": _corr(x[~half], y[~half]),
        "fifths_bps": [float(y[fifth == q].mean()) if (fifth == q).any() else None for q in range(5)]}


def order_book_study(symbol: str, start: date, end: date, now: datetime | None = None) -> dict:
    """Both days included."""
    now = now or datetime.now(timezone.utc)
    if not SAFE.match(symbol) or symbol != symbol.upper():
        raise LakeError("Binance symbols are written in capitals, for example BTCUSDT")
    if start < FIRST:
        raise LakeError(f"Binance's order book history starts on {FIRST}.")
    if end < start:
        raise LakeError("End must not be before start.")
    if end >= now.date():
        raise LakeError(f"Binance publishes each day after it ends (UTC). The last day to ask for is {now.date() - timedelta(days=1)}.")
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    if len(days) > MAX_DAYS:
        raise LakeError(f"{len(days)} days; the limit is {MAX_DAYS} at a time.")
    with ThreadPoolExecutor(binance.WORKERS) as pool:
        got = list(pool.map(lambda d: _day(symbol, d), days))
    missing = [d.isoformat() for d, g in zip(days, got) if g is None]
    if len(missing) == len(days):
        raise LakeError(f"Binance has no order book history for {symbol} in those dates. It covers USD-M perpetuals, for example BTCUSDT.")

    first = int(datetime(start.year, start.month, start.day, tzinfo=timezone.utc).timestamp())
    grid = first + STEP * np.arange(1, len(days) * 86400 // STEP + 1)
    bands = sorted({b for g in got if g for b in g[1]})
    leans = {b: np.full(len(grid), np.nan) for b in bands}
    for g in got:
        if g:
            at = (g[0] - grid[0]) // STEP
            for b, v in g[1].items():
                leans[b][at] = v
    bars = binance.read_bars("binance-perp", symbol, "5m", datetime.fromtimestamp(first, timezone.utc).isoformat(),
                             datetime.fromtimestamp(int(grid[-1]), timezone.utc).isoformat(), now=now)
    price = np.full(len(grid), np.nan)
    closes = bars["ts"].cast(pa.int64()).to_numpy() // 1_000_000 + STEP      # when each bar closed
    price[(closes - grid[0]) // STEP] = bars["close"].to_numpy()

    rows = [_cell(b, h, grid, leans[b], price) for b in bands for h in HORIZONS]
    tests = sum(r["corr"] is not None for r in rows)
    strict = NormalDist().inv_cdf(1 - 0.025 / tests) if tests else None
    for r in rows:
        r["passes"] = bool(strict and r["t"] is not None and abs(r["t"]) >= strict)
    return {
        "market": "binance-perp", "symbol": symbol, "start": start.isoformat(), "end": end.isoformat(), "days": len(days),
        "missing_days": missing, "samples": int(np.isfinite(price).sum()), "tests": tests, "strict_t": strict, "rows": rows,
    }
