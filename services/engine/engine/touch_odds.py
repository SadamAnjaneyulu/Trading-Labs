"""The chance that Nifty touches a level: the past days table that passed reel_study.py's test 1.

The odds are the share of earlier days that went that far, measured in units of each day's own expected move, from
the same clock time. Passed on 2021 to 14 Nov 2024 (worst band off by 4.5 points within 60 minutes, 3.6 by 15:30).
Not checked on later days. It says how far price may go, not which way.
"""
from __future__ import annotations

import math
from datetime import date

import numpy as np

from . import reel_study as rs

LEAST_DAYS = 100


def table(d: rs.Days, variance: dict[date, float], today_variance: float) -> list[dict]:
    """d: the past days that may be counted, 1 minute. variance: each one's 09:15 forecast, made at the time."""
    if d.n <= LEAST_DAYS:
        raise ValueError(f"The touch odds need {LEAST_DAYS} past sessions with full 1 minute bars.")
    v = np.array([variance.get(x, math.nan) for x in d.dates])
    profile = rs.past_profile(d)
    # Each minute's usual share of a day's movement, for today: the average over every counted day.
    moves = np.diff(np.log(np.column_stack([d.o[:, 0], d.c])), axis=1) ** 2
    usual = (moves / np.maximum(moves.sum(axis=1, keepdims=True), 1e-18)).mean(axis=0)
    out = []
    for horizon, span in rs.HORIZONS.items():
        _, sigma, scaled = rs.touch_scaled(d, v, profile, span)
        past = np.flatnonzero(np.isfinite(sigma[:, 0]))
        if len(past) < LEAST_DAYS:
            raise ValueError(f"The touch odds need {LEAST_DAYS} past sessions with a forecast and have {len(past)}.")
        for j, m in enumerate(rs.TOUCH_TIMES):
            expected = math.sqrt(today_variance * float(usual[m:min(m + span, rs.MINUTES)].sum()))
            at = f"{(555 + m) // 60}:{(555 + m) % 60:02d}"
            for k in rs.TOUCH_K:
                out.append({"horizon": horizon, "at": at, "k": k, "move": k * expected, "of": int(len(past)),
                            "up": int((scaled[past, j, 0] >= k).sum()), "down": int((scaled[past, j, 1] >= k).sum())})
    return out
