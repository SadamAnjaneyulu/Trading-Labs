"""What followed a market condition, against what normally follows.

A condition is a yes or no on each bar, known at that bar's close. The forward return starts at the next bar's open.
"Normal" is the same return from every bar at the same time into the session, so a time of day pattern is not
mistaken for the condition. No trade, no exit rule and no costs: this measures, it does not trade.
"""
from __future__ import annotations

import math
from datetime import datetime, timezone

import numpy as np

from .backtest import BacktestError
from .research import student_t_p

MIN_BARS = 30


def event_study(t, events: list[datetime], horizons: list[int], to_close: bool, tests: int) -> dict:
    """`t` is a bars table in time order. `events` are the ts of the bars where the condition held. `tests` is how
    many things have been tried on this instrument, this study's horizons included: p values are multiplied by it."""
    n = t.num_rows
    if n < MIN_BARS:
        raise BacktestError("Too few bars for that market, symbol, timeframe and date range.")
    ts = [x if x.tzinfo else x.replace(tzinfo=timezone.utc) for x in t["ts"].to_pylist()]
    day = t["session_date"].to_pylist()
    o = np.asarray(t["open"].to_numpy(zero_copy_only=False), float)
    c = np.asarray(t["close"].to_numpy(zero_copy_only=False), float)
    if not (np.all(o > 0) and np.all(c > 0)):
        raise BacktestError("These bars hold a price of zero or less.")

    new = np.r_[True, np.array([day[i] != day[i - 1] for i in range(1, n)])]
    sess = np.cumsum(new) - 1
    starts = np.flatnonzero(new)
    last = np.r_[starts[1:], n][sess] - 1          # the last bar of each bar's session
    n_sess = len(starts)
    intraday = n > 1.5 * n_sess
    epoch = np.array([x.timestamp() for x in ts])
    # Seconds into the session, so a clock change for daylight saving does not move a slot.
    slot = np.unique((epoch - epoch[starts][sess]).astype(np.int64), return_inverse=True)[1] if intraday else np.zeros(n, int)

    at = {x: i for i, x in enumerate(ts)}
    idx = []
    for e in events:
        i = at.get(e if e.tzinfo else e.replace(tzinfo=timezone.utc))
        if i is None:
            raise BacktestError(f"The condition named a bar that is not in the data: {e.isoformat()}.")
        idx.append(i)
    idx = np.unique(np.array(idx, int))

    wanted: list[int | str] = sorted({int(h) for h in horizons})
    if any(h < 1 for h in wanted):
        raise BacktestError("A horizon is a number of bars, 1 or more.")
    if to_close and intraday:
        wanted.append("close")
    if not wanted:
        raise BacktestError("Give at least one horizon.")

    rows = []
    for h in wanted:
        j = np.arange(n)
        end = last if h == "close" else j + h
        ok = (j + 1 < n) & (end < n)
        ok &= np.where(ok, sess[np.minimum(j + 1, n - 1)] == sess, False) if intraday else True
        ok &= np.where(ok, sess[np.minimum(end, n - 1)] == sess, False) if intraday else True
        r = np.full(n, np.nan)
        r[ok] = c[end[ok]] / o[j[ok] + 1] - 1
        total, count = np.bincount(slot[ok], r[ok], slot.max() + 1), np.bincount(slot[ok], minlength=slot.max() + 1)
        normal = (total / np.maximum(count, 1))[slot]

        # Events whose windows would overlap are one observation, not several: the later ones are left out.
        take, free = [], 0
        for i in idx:
            if ok[i] and i >= free:
                take.append(i)
                free = end[i] + 1 if h == "close" else i + h
        rows.append(_row(h, np.array(take, int), r, normal, sess, day, n_sess, tests))

    return {
        "bars": n, "sessions": n_sess, "first_session": day[0].isoformat(), "last_session": day[-1].isoformat(),
        "intraday": bool(intraday), "events_flagged": int(len(idx)), "tests": int(tests), "rows": rows,
    }


def _row(h, take: np.ndarray, r: np.ndarray, normal: np.ndarray, sess: np.ndarray, day: list, n_sess: int, tests: int) -> dict:
    if not len(take):
        return {"horizon": h, "events": 0, "sessions": 0, "mean_pct": None, "median_pct": None, "up_pct": None,
                "normal_pct": None, "excess_pct": None, "t": None, "p": None, "p_adjusted": None,
                "first_half_pct": None, "second_half_pct": None, "lead": False, "years": []}
    got, usual = r[take] * 100, normal[take] * 100
    extra = got - usual
    days, where = np.unique(sess[take], return_inverse=True)
    # One number a session, so several events on one day do not count as independent evidence.
    per = np.bincount(where, extra) / np.bincount(where)
    mean = float(per.mean())
    tval = p = None
    if len(per) > 1:
        sd = float(per.std(ddof=1))
        if sd > 0:
            tval = mean / (sd / math.sqrt(len(per)))
            p = student_t_p(tval, len(per) - 1)
    adjusted = None if p is None else min(1.0, p * max(1, tests))
    half = sess[take] < n_sess / 2
    first = float(extra[half].mean()) if half.any() else None
    second = float(extra[~half].mean()) if (~half).any() else None
    year = np.array([day[i].year for i in take])
    return {
        "horizon": h, "events": int(len(take)), "sessions": int(len(per)),
        "mean_pct": float(got.mean()), "median_pct": float(np.median(got)), "up_pct": float((got > 0).mean() * 100),
        "normal_pct": float(usual.mean()), "excess_pct": mean, "t": tval, "p": p, "p_adjusted": adjusted,
        "first_half_pct": first, "second_half_pct": second,
        "lead": bool(adjusted is not None and adjusted < 0.05 and first is not None and second is not None
                     and first * mean > 0 and second * mean > 0),
        "years": [{"year": int(y), "events": int((year == y).sum()), "excess_pct": float(extra[year == y].mean())} for y in np.unique(year)],
    }
