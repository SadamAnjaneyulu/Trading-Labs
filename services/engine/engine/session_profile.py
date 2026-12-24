"""Empirical remaining-session high/low excursions from complete minute bars."""
from __future__ import annotations

from datetime import date, datetime, time, timedelta, timezone
from typing import Literal

import numpy as np
import pyarrow as pa
from fastapi import HTTPException
from pydantic import Field

from .api import Strict, app
from .lake import Lake
from .recent import MOST, Bars, topped

Market = Literal["nse", "bse", "binance", "binance-perp"]
INDIA_MARKETS = {"nse", "bse"}
IST = timezone(timedelta(hours=5, minutes=30))
MINUTE_US = 60_000_000
DAY_US = 1440 * MINUTE_US
LOOKBACK_DAYS = 100
MAX_SESSIONS = 60
MIN_SESSIONS = 20
MIN_COVERAGE_SESSIONS = 10


def session_profile(table: pa.Table, market: Market, before: date) -> dict:
    """Index 0 is the session open. Index n uses the close of the nth bar."""
    india = market in INDIA_MARKETS
    start_minute, end_minute = (9 * 60 + 15, 15 * 60 + 30) if india else (0, 1440)
    session_minutes = end_minute - start_minute
    stamps = table["ts"].cast(pa.timestamp("us", tz="UTC")).cast(pa.int64()).to_numpy()
    local_stamps = stamps + (330 * MINUTE_US if india else 0)
    days, times = np.divmod(local_stamps, DAY_US)
    cutoff = (before - date(1970, 1, 1)).days
    regular = (
        (days >= cutoff - LOOKBACK_DAYS) & (days < cutoff)
        & (times >= start_minute * MINUTE_US) & (times < end_minute * MINUTE_US)
    )
    indices = np.flatnonzero(regular)
    indices = indices[np.argsort(local_stamps[indices], kind="stable")]
    session_days, starts, counts = np.unique(days[indices], return_index=True, return_counts=True)
    expected_times = np.arange(start_minute, end_minute, dtype=np.int64) * MINUTE_US
    prices = [np.asarray(table[name].to_numpy(), dtype=float) for name in ("open", "high", "low", "close")]
    dates, sessions = [], []
    for day, start, count in zip(session_days[::-1], starts[::-1], counts[::-1]):
        if count != session_minutes:
            continue
        rows = indices[start:start + count]
        if not np.array_equal(times[rows], expected_times):
            continue
        ohlc = np.stack([column[rows] for column in prices])
        open_, high, low, close = ohlc
        if not (
            np.isfinite(ohlc).all() and (ohlc > 0).all()
            and (low <= np.minimum(open_, close)).all() and (high >= np.maximum(open_, close)).all()
        ):
            continue
        dates.append(str(np.datetime64(int(day), "D")))
        sessions.append(ohlc)
        if len(sessions) == MAX_SESSIONS:
            break
    if len(sessions) < MIN_SESSIONS:
        raise ValueError(f"Need {MIN_SESSIONS} complete one-minute sessions, found {len(sessions)}.")

    open_, high, low, close = np.stack(sessions[::-1], axis=1)
    anchor = np.column_stack((open_[:, 0], close))
    squared = np.square(np.diff(np.log(anchor), axis=1))
    volatility = np.sqrt(np.column_stack((np.zeros(len(sessions)), np.cumsum(squared, axis=1))))
    future_low = np.minimum.accumulate(low[:, ::-1], axis=1)[:, ::-1]
    future_high = np.maximum.accumulate(high[:, ::-1], axis=1)[:, ::-1]
    down = np.zeros_like(anchor)
    up = np.zeros_like(anchor)
    down[:, :-1] = np.minimum(0, future_low / anchor[:, :-1] - 1)
    up[:, :-1] = np.maximum(0, future_high / anchor[:, :-1] - 1)
    lower = np.quantile(down, 0.1, axis=0)
    upper = np.quantile(up, 0.9, axis=0)
    rv50 = np.median(volatility, axis=0)

    coverage = [None] * (session_minutes + 1)
    if len(sessions) >= MIN_SESSIONS + MIN_COVERAGE_SESSIONS:
        hits = np.zeros(session_minutes + 1, dtype=int)
        for index in range(MIN_SESSIONS, len(sessions)):
            prior_low = np.quantile(down[:index], 0.1, axis=0)
            prior_high = np.quantile(up[:index], 0.9, axis=0)
            hits += (down[index] >= prior_low) & (up[index] <= prior_high)
        coverage = (hits / (len(sessions) - MIN_SESSIONS)).tolist()

    return {
        "first": dates[-1],
        "last": dates[0],
        "sessions": len(sessions),
        "points": [
            {"low": lo, "high": hi, "rv50": rv, "coverage": hit}
            for lo, hi, rv, hit in zip(lower.tolist(), upper.tolist(), rv50.tolist(), coverage)
        ],
    }


class SessionProfileIn(Strict):
    market: Market
    symbol: str = Field(pattern=r"^[A-Za-z0-9._-]{1,64}$")
    before: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    recent: Bars | None = Field(None, max_length=MOST)      # finished sessions the store may lack, see recent.py


@app.post("/options/session-profile")
def options_session_profile(body: SessionProfileIn):
    try:
        before = date.fromisoformat(body.before)
        zone = IST if body.market in INDIA_MARKETS else timezone.utc
        start = datetime.combine(before - timedelta(days=LOOKBACK_DAYS), time.min, zone)
        end = datetime.combine(before, time.min, zone)
        table = Lake.from_env().read_bars(body.market, body.symbol, "1m", start.isoformat(), end.isoformat())
        if body.market in INDIA_MARKETS:
            table = topped(table, body.recent, before)
        return session_profile(table, body.market, before)
    except (ValueError, OverflowError) as err:
        raise HTTPException(422, str(err))
