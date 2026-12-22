"""The 09:15 card: how far Nifty can go today, from the forecast tested in day_study.py.

Everything that is fitted or counted (the regression, the size of one standard deviation, how often each level was
reached, what calm and wild days did) uses only days before `frozen_before`. Later days supply inputs alone:
yesterday's move, the last week and month, India VIX and the last close. So days held back for an out of sample
test are not fitted or scored here, and can still test this forecast.

It gives no trend or range call: day_study.py found none that beat luck.
"""
from __future__ import annotations

import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
from fastapi import HTTPException
from pydantic import Field

from . import day_study as ds
from .api import Strict, app
from .lake import Lake, LakeError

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


def card(d: ds.Days, vix_by_day: dict[date, float], today: date, open_: float, frozen_before: date) -> dict:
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
    X, _ = ds.design(dates, rv, gap, vix)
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
    past_var = np.exp(walked + walked_spread / 2)
    var[:k] = past_var
    open_past, close = s["open"][:k], s["close"][:k]
    z = np.log(close / open_past) / np.sqrt(past_var)
    scale = float(np.sqrt(np.nanmean(z ** 2)))
    said = ds.past_scale(z) * np.sqrt(past_var)             # each past day's standard deviation, from days before it
    known = np.isfinite(said)
    today_sd = scale * math.sqrt(var[-1])

    end = np.log(close / open_past)[known]
    up = np.log(s["high"][:k] / open_past)[known]
    down = np.log(open_past / s["low"][:k])[known]
    sd = said[known]
    of = int(known.sum())
    levels = [{"sd": sign * n, "price": float(open_ * math.exp(sign * n * today_sd)),
               "reached": int(((up if sign > 0 else down) >= n * sd).sum()), "of": of}
              for sign, n in ((1, 2), (1, 1), (-1, 1), (-1, 2))]
    closes = [{"sd": n, "inside": int((np.abs(end) <= n * sd).sum()), "of": of} for n in ds.LEVELS]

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
        "sd": float(math.expm1(today_sd)), "sd_points": float(open_ * math.expm1(today_sd)),
        "fitted_to": d.dates[k - 1].isoformat(), "counted_from": d.dates[int(np.flatnonzero(known)[0])].isoformat(),
        "levels": levels, "closes": closes,
        "size": {"label": SIZES[mine], "days": int(len(days)), "range": float(np.median(width)),
                 "over_1_percent": int((moved > 0.01).sum())},
    }


class MorningIn(Strict):
    today: date
    frozen_before: date
    open: float = Field(gt=0, le=1_000_000)


@app.post("/markets/morning")
def markets_morning(body: MorningIn):
    try:
        lake = Lake.from_env()
        start = datetime.fromisoformat(ds.START)
        end = datetime.combine(body.today, datetime.min.time(), timezone.utc)      # before today's 09:15
        read = lambda symbol: lake.read_bars("nse", symbol, "1m", start.isoformat(), end.isoformat(), hours=ds.HOURS)
        bars = read("NIFTY")
        if not bars.num_rows:
            raise ValueError("No Nifty bars are stored.")
        v = read("INDIAVIX")
        vix = {d: float(c) for d, c in zip(v["session_date"].to_pylist(), v["close"].to_pylist()) if c and c > 0}
        return card(ds.to_days(bars), vix, body.today, body.open, body.frozen_before)
    except (ValueError, OverflowError, LakeError) as err:
        raise HTTPException(422, str(err))
