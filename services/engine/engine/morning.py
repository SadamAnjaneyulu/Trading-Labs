"""The 09:15 card: how far Nifty can go today, from the forecast tested in day_study.py.

Everything that is fitted or counted (the regression, the size of one standard deviation, how often each level was
reached, what calm and wild days did) uses only days before `frozen_before`. Later days supply inputs alone:
yesterday's move, the last week and month, India VIX and the last close. So days held back for an out of sample
test are not fitted or scored here, and can still test this forecast.

During the day, `during` updates how much is left to move from today's bars so far (update_study.py).

It gives no trend or range call: day_study.py found none that beat luck.
"""
from __future__ import annotations

import hashlib
import math
from datetime import date, datetime, timedelta, timezone
from time import monotonic
from typing import Annotated, Literal

import numpy as np
import pyarrow as pa
from fastapi import HTTPException
from pydantic import Field

from . import day_study as ds
from . import update_study as us
from .api import Strict, app
from .fingerprint import ENGINE_COMMIT
from .lake import Lake, LakeError
from .recent import CLOSE_MINUTE, IST_SECONDS, MOST, Bars, added

MIN_FIT_DAYS = 500                  # days with India VIX before the model is worth showing
OLDEST_DAYS = 7                     # stored data older than this says nothing about today
SIZES = ("calm", "normal", "wild")


def _until(d: ds.Days, day: date) -> ds.Days:
    n = sum(x < day for x in d.dates)
    return ds.Days(d.dates[:n], d.o[:n], d.h[:n], d.l[:n], d.c[:n], d.bars[:n], d.filled)


def previous_weekday(day: date) -> date:
    day -= timedelta(days=1)
    while day.weekday() >= 5:
        day -= timedelta(days=1)
    return day


def _prepare(d: ds.Days, vix_by_day: dict[date, float], today: date, open_: float, frozen_before: date) -> dict:
    """The stored days before today, and the 09:15 variance of each of them and of today."""
    d = _until(d, today)
    if not d.n:
        raise ValueError("No Nifty sessions are stored before today.")
    last = d.dates[-1]
    if (today - last).days > OLDEST_DAYS:
        raise ValueError(f"The stored Nifty data ends on {last}. Download newer data first.")
    if last not in vix_by_day:
        raise ValueError(f"India VIX is not stored for {last}. Download it first.")
    s = ds.shape(d)
    if abs(open_ / s["close"][-1] - 1) > 0.15:
        raise ValueError(f"That open is more than 15% from the last stored close of {s['close'][-1]:.0f}. Check it.")

    # Today is one more row: its open and gap are known, nothing else.
    dates = d.dates + [today]
    rv = np.r_[np.maximum(s["rv"], 1e-12), np.nan]
    gap = np.r_[np.nan, np.log(np.r_[s["open"][1:], open_] / s["close"])]
    vix = np.r_[[vix_by_day.get(x, np.nan) for x in d.dates], np.nan]
    X, other = ds.design(dates, rv, gap, vix)
    y = np.log(rv[:-1])

    frozen = np.array([x < min(frozen_before, today) for x in d.dates])
    k = int(frozen.sum())                                   # the days that may be fitted and counted
    ok = np.isfinite(X[:k]).all(axis=1) & np.isfinite(y[:k])
    if ok.sum() < MIN_FIT_DAYS:
        raise ValueError(f"The forecast needs {MIN_FIT_DAYS} sessions with India VIX to learn from and has {int(ok.sum())}.")
    beta = np.linalg.lstsq(X[:k][ok], y[:k][ok], rcond=None)[0]
    spread = float(np.var(y[:k][ok] - X[:k][ok] @ beta))
    var = np.exp(X @ beta + spread / 2)                     # today's, and each later day's size from inputs
    if not np.isfinite(var[-1]):
        raise ValueError("Some inputs for today are missing from the stored data.")
    # On the days that were fitted, use what would have been said on each of them at the time.
    walked, walked_spread = ds.walk_ols(X[:k], y[:k], ds.FIT_VARIANCE)
    var[:k] = np.exp(walked + walked_spread / 2)
    return {"d": d, "s": s, "var": var, "implied": other["vix"], "frozen": frozen, "k": k, "last": last}


def _counted(price: np.ndarray, high: np.ndarray, low: np.ndarray, close: np.ndarray, var: np.ndarray,
             at: float, today_var: float) -> dict:
    """Today's 1 and 2 standard deviation levels around `at`, and how often earlier days reached theirs."""
    z = np.log(close / price) / np.sqrt(var)
    scale = float(np.sqrt(np.nanmean(z ** 2)))
    said = ds.past_scale(z) * np.sqrt(var)                  # each past day's standard deviation, from days before it
    known = np.isfinite(said) & np.isfinite(z)
    today_sd = scale * math.sqrt(today_var)
    end = np.log(close / price)[known]
    up, down, sd = np.log(high / price)[known], np.log(price / low)[known], said[known]
    of = int(known.sum())
    levels = [{"sd": sign * n, "price": float(at * math.exp(sign * n * today_sd)),
               "reached": int(((up if sign > 0 else down) >= n * sd).sum()), "of": of}
              for sign, n in ((1, 2), (1, 1), (-1, 1), (-1, 2))]
    closes = [{"sd": n, "inside": int((np.abs(end) <= n * sd).sum()), "of": of} for n in ds.LEVELS]
    return {"sd": float(math.expm1(today_sd)), "sd_points": float(at * math.expm1(today_sd)),
            "levels": levels, "closes": closes, "known": known}


def card(d: ds.Days, vix_by_day: dict[date, float], today: date, open_: float, frozen_before: date,
         minutes=None) -> dict:                        # reel_study.Days, 1 minute
    p = _prepare(d, vix_by_day, today, open_, frozen_before)
    d, s, var, k, last = p["d"], p["s"], p["var"], p["k"], p["last"]
    out = _counted(s["open"][:k], s["high"][:k], s["low"][:k], s["close"][:k], var[:k], open_, var[-1])
    known = out.pop("known")

    size = ds.thirds(ds.past_rank(np.sqrt(var)))
    mine = int(size[-1])
    days = np.flatnonzero(known & (size[:k] == mine))
    if mine < 0 or not len(days):
        raise ValueError("Too few earlier days to say whether today is calm or wild.")
    width = (s["high"][days] - s["low"][days]) / s["open"][days]
    moved = np.abs(s["close"][days] - s["open"][days]) / s["open"][days]
    return {
        "date": today.isoformat(), "open": float(open_), "data_to": last.isoformat(),
        "stale": last < previous_weekday(today), "last_close": float(s["close"][-1]),
        "gap": float(open_ / s["close"][-1] - 1), "vix": float(vix_by_day[last]),
        "fitted_to": d.dates[k - 1].isoformat(), "counted_from": d.dates[int(np.flatnonzero(known)[0])].isoformat(),
        "size": {"label": SIZES[mine], "days": int(len(days)), "range": float(np.median(width)),
                 "over_1_percent": int((moved > 0.01).sum())},
    } | out | _touch(minutes, d.dates[:k], var, k)


def _touch(minutes, counted: list, var: np.ndarray, k: int) -> dict:
    """The touch odds from the same counted days, or why there are none. It never stops the card."""
    if minutes is None:
        return {}
    from . import touch_odds                  # here, because it leads back to this module
    known = dict(zip(counted, (float(x) for x in var[:k])))
    # Every 1 minute day up to the last counted one, as in the test: one without a forecast still shapes the usual day.
    upto = np.array([x <= counted[-1] for x in minutes.dates], bool)
    try:
        return {"touch": touch_odds.table(minutes.take(upto), known, float(var[-1]))}
    except ValueError as err:
        return {"touch_error": str(err)}


def today_slots(minutes: list[tuple[int, float, float, float, float]]) -> tuple[float, np.ndarray]:
    """Today's open and the close of each 5 minute bar that has finished, from (minutes after 09:15, o, h, l, c).
    As in day_study.py the clock decides the bar, and a bar with no minute is flat at the last price."""
    minutes = sorted(m for m in minutes if 0 <= m[0] < 375)
    if not minutes or minutes[0][0] != 0:
        raise ValueError("Today's bars do not start at 09:15.")
    k = min((minutes[-1][0] + 1) // 5, max(us.TIMES))
    if k < 1:
        raise ValueError("The first update comes at 09:20.")
    last: dict[int, float] = {}
    for minute, *_, close in minutes:
        if minute // 5 < k:
            last[minute // 5] = close
    if k - len(last) > max(1, k // 15):
        raise ValueError("Today's bars have gaps, so the move so far cannot be measured.")
    closes, price = [], minutes[0][1]
    for j in range(k):
        price = last.get(j, price)
        closes.append(price)
    return float(minutes[0][1]), np.array(closes)


def during(d: ds.Days, vix_by_day: dict[date, float], today: date, minutes: list, frozen_before: date) -> dict:
    """How much is left to move, from today's bars so far: update_study.py's updated forecast."""
    open_, closes = today_slots(minutes)
    bars, price = len(closes), float(closes[-1])
    p = _prepare(d, vix_by_day, today, open_, frozen_before)
    d, s, var, frozen, k = p["d"], p["s"], p["var"], p["frozen"], p["k"]
    moves = np.diff(np.log(np.column_stack([s["open"], d.c])), axis=1)
    usable = frozen & (d.bars == ds.BARS_A_DAY)
    rest = np.r_[np.where(usable, np.maximum(np.nansum(moves[:, bars:] ** 2, axis=1), 1e-12), np.nan), np.nan]
    mine = float(np.sum(np.diff(np.log(np.r_[open_, closes])) ** 2))
    so_far = np.maximum(np.r_[np.nansum(moves[:, :bars] ** 2, axis=1), mine], 1e-12)
    X = np.column_stack([np.ones(len(rest)), np.log(so_far), np.log(var), np.log(p["implied"])])
    fit, spread = ds.walk_ols(X, np.log(rest), ds.FIT_VARIANCE)
    raw = np.exp(fit + spread / 2)
    updated, kept = us.rescale(raw, rest), us.rescale(var, rest)
    if not (np.isfinite(updated[-1]) and np.isfinite(kept[-1])):
        raise ValueError("Too few earlier days to update the forecast at this time.")
    reading = updated / kept

    # Where today's reading sits among earlier ones at this time, and what followed readings like it.
    past = np.flatnonzero(np.isfinite(reading[:k]) & usable[:k])
    group = ds.thirds(ds.past_rank(np.r_[reading[past], reading[-1]]))
    label = int(group[-1])
    like = past[group[:-1] == label]
    if label < 0 or not len(like):
        raise ValueError("Too few earlier days to say whether today is running hot or calm.")

    high = np.nanmax(d.h[:, bars:], axis=1)
    low = np.nanmin(d.l[:, bars:], axis=1)
    out = _counted(np.where(usable, d.c[:, bars - 1], np.nan)[:k], high[:k], low[:k], s["close"][:k], raw[:k],
                   price, raw[-1])
    known = out.pop("known")
    return {
        "date": today.isoformat(), "as_at": us.clock(bars), "final": bars >= max(us.TIMES), "open": open_, "price": price,
        "data_to": p["last"].isoformat(), "stale": p["last"] < previous_weekday(today),
        "fitted_to": d.dates[k - 1].isoformat(), "counted_from": d.dates[int(np.flatnonzero(known)[0])].isoformat(),
        "label": ("calmer", "usual", "hotter")[label],
        "reading": float(math.sqrt(reading[-1])),
        "followed": {"days": int(len(like)), "moved": float(math.sqrt(np.mean(rest[like] / kept[like])))},
    } | out


_READ: dict[date, tuple[float, ds.Days, dict]] = {}
_BARS: dict[date, object] = {}          # the 1 minute bars behind it, for the touch odds
KEEP_SECONDS = 600                  # the stored days are read once, then reused for this long


class Recent(Strict):
    """Finished sessions ICICI has that may not be stored yet. See recent.py."""
    nifty: Bars = Field(default_factory=list, max_length=MOST)
    vix: Bars = Field(default_factory=list, max_length=MOST)


def _read(today: date, recent: Recent | None) -> tuple[ds.Days, dict, object]:
    """The stored days before today, India VIX at each close and the minute bars behind them, with any recent
    sessions the store lacks."""
    days, vix = _stored(today)
    bars = _BARS.get(today)               # one look: another request may replace it at any time
    if recent is None or bars is None:
        return days, vix, bars
    return joined(days, vix, bars, recent.nifty, recent.vix, today)


def joined(days: ds.Days, vix: dict, bars, series: list, vix_bars: list, today: date) -> tuple[ds.Days, dict, object]:
    """The stored days, VIX closes and minute bars of one series, with the finished sessions the store lacks."""
    stored = days
    extra = added(bars, series, today)
    if extra.num_rows:
        more = ds.to_days(extra)
        if more.n:
            keep = sum(d < more.dates[0] for d in days.dates)
            days = ds.Days(days.dates[:keep] + more.dates,
                           *(np.concatenate([a[:keep], b]) for a, b in zip((days.o, days.h, days.l, days.c, days.bars),
                                                                         (more.o, more.h, more.l, more.c, more.bars))),
                           days.filled + more.filled)
            bars = pa.concat_tables([bars.filter(pa.array([d < more.dates[0] for d in bars["session_date"].to_pylist()])), extra])
    if vix:
        # India VIX is only its close here, so a day counts once its bars reach the end of the session.
        last = max(vix)
        closes = {}
        for b in sorted(vix_bars, key=lambda b: b.at):
            day, second = divmod(b.at // 1000 + IST_SECONDS, 86_400)
            day = date(1970, 1, 1) + timedelta(days=day)
            if last < day < today and second // 60 < CLOSE_MINUTE:
                closes[day] = (second // 60, b.close)
        vix = vix | {d: c for d, (minute, c) in closes.items() if minute >= CLOSE_MINUTE - 5}
    # The newest day must have its India VIX close, or the forecast would refuse to run: leave added days off until it does.
    while days.n and stored.n and days.dates[-1] > stored.dates[-1] and days.dates[-1] not in vix:
        days = _until(days, days.dates[-1])
    return days, vix, bars


def _stored(today: date) -> tuple[ds.Days, dict]:
    """Nifty's stored days before today and India VIX at each close."""
    held = _READ.get(today)
    if held and monotonic() - held[0] < KEEP_SECONDS:
        return held[1], held[2]
    lake = Lake.from_env()
    start = datetime.fromisoformat(ds.START)
    end = datetime.combine(today, datetime.min.time(), timezone.utc)      # before today's 09:15
    read = lambda symbol: lake.read_bars("nse", symbol, "1m", start.isoformat(), end.isoformat(), hours=ds.HOURS)
    bars = read("NIFTY")
    if not bars.num_rows:
        raise ValueError("No Nifty bars are stored.")
    v = read("INDIAVIX")
    vix = {d: float(c) for d, c in zip(v["session_date"].to_pylist(), v["close"].to_pylist()) if c and c > 0}
    days = ds.to_days(bars)
    _BARS.clear()
    _BARS[today] = bars
    if days.n and days.dates[-1] in vix:          # keep only a complete read, so a new download shows at once
        _READ.clear()
        _READ[today] = (monotonic(), days, vix)
    return days, vix


def _made(body, days: ds.Days, vix: dict) -> dict:
    """What one reading was worked out from: the engine's version and a fingerprint of the stored days, VIX and request."""
    h = hashlib.sha256(body.model_dump_json().encode())
    for a in (days.o, days.h, days.l, days.c):
        h.update(np.ascontiguousarray(a, dtype="float64").tobytes())
    h.update(repr(([d.isoformat() for d in days.dates], sorted((d.isoformat(), v) for d, v in vix.items()))).encode())
    return {"engine": ENGINE_COMMIT, "inputs": h.hexdigest()}


class MorningIn(Strict):
    today: date
    frozen_before: date
    open: float = Field(gt=0, le=1_000_000)
    recent: Recent | None = None


@app.post("/markets/morning")
def markets_morning(body: MorningIn):
    try:
        from . import reel_study              # here, because it leads back to this module
        days, vix, bars = _read(body.today, body.recent)
        minutes = None if bars is None else reel_study.to_days(bars)
        return card(days, vix, body.today, body.open, body.frozen_before, minutes) | {"made": _made(body, days, vix)}
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))


Price = Annotated[float, Field(gt=0, le=1_000_000)]


class MinuteIn(Strict):
    at: int                          # when the minute began, epoch milliseconds
    open: Price
    high: Price
    low: Price
    close: Price


class IntradayIn(Strict):
    today: date
    frozen_before: date
    bars: list[MinuteIn] = Field(min_length=1, max_length=400)
    recent: Recent | None = None


@app.post("/markets/intraday")
def markets_intraday(body: IntradayIn):
    try:
        opening = datetime.combine(body.today, datetime.min.time(), timezone.utc).timestamp() + ds.OPEN_UTC
        minutes = [(int((b.at / 1000 - opening) // 60), b.open, b.high, b.low, b.close) for b in body.bars]
        days, vix, _ = _read(body.today, body.recent)
        return during(days, vix, body.today, minutes, body.frozen_before) | {"made": _made(body, days, vix)}
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))


class BlocksIn(IntradayIn):
    symbol: Literal["NIFTY", "BANKNIFTY", "SENSEX"] = "NIFTY"


@app.post("/markets/blocks15")
def markets_blocks15(body: BlocksIn):
    from . import blocks15_live               # here, because it builds on this module
    try:
        opening = datetime.combine(body.today, datetime.min.time(), timezone.utc).timestamp() + ds.OPEN_UTC
        minutes = [(int((b.at / 1000 - opening) // 60), b.open, b.high, b.low, b.close) for b in body.bars]
        days, vix = blocks15_live.read(body.today, body.symbol, body.recent)
        out = blocks15_live.reading(days, vix, body.today, minutes, body.frozen_before, body.symbol)
        return out | {"made": _made(body, days, vix)}
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))
