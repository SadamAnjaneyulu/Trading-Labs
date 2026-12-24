"""How two series move together: correlation, beta, and whether one moves before the other. A study, not a strategy.

Both are cut to the bars they share. A return is from one shared bar's close to the next, inside one session for
intraday bars, so the overnight gap is not mixed in. Daily bars run across sessions. Lag k pairs the first series'
return with the other's k bars earlier: a positive k means the other moved first.

Read lead and lag with care: an index is built from trades that did not all happen at the same instant, so it can
look late against a busy share over a minute or two without there being anything to trade.
"""
from __future__ import annotations

import math

import numpy as np

from .backtest import BacktestError, Bars

MIN_PAIRS = 30


def _corr(x: np.ndarray, y: np.ndarray) -> float | None:
    if len(x) < 3 or x.std() == 0 or y.std() == 0:
        return None
    return float(np.corrcoef(x, y)[0, 1])


def _p(r: float | None, n: int) -> float | None:
    """Two sided p for zero correlation, by Fisher's transform. Good at the sample sizes accepted here."""
    if r is None or n < 4:
        return None
    if abs(r) >= 1:
        return 0.0
    return math.erfc(abs(math.atanh(r)) * math.sqrt(n - 3) / math.sqrt(2))


def _round(v: float | None, d: int = 6) -> float | None:
    return None if v is None or not math.isfinite(v) else round(float(v), d)


def relationship(a: Bars, b: Bars, *, daily: bool, max_lag: int, share: float | None) -> dict:
    """share: keep only the older part of the shared sessions, so the newest stay unread."""
    ts, ia, ib = np.intersect1d(a.ts, b.ts, return_indices=True)
    if len(ts) < MIN_PAIRS:
        raise BacktestError("The two series share too few bars. Check the dates and the bar size.")
    days = [a.session_date[s] for s in a.session[ia]]
    shared = sorted(set(days))
    if share is not None:
        last = shared[max(1, int(len(shared) * share)) - 1]
        keep = np.array([d <= last for d in days])
        ia, ib, days = ia[keep], ib[keep], [d for d in days if d <= last]
        shared = [d for d in shared if d <= last]
    ca, cb = a.c[ia], b.c[ib]
    if (ca <= 0).any() or (cb <= 0).any():
        raise BacktestError("Prices must be positive to take returns.")
    day = np.array([d.toordinal() for d in days])
    ok = np.ones(len(day) - 1, dtype=bool) if daily else day[1:] == day[:-1]
    ra, rb = np.diff(np.log(ca))[ok], np.diff(np.log(cb))[ok]
    group = day[1:][ok]
    n = len(ra)
    if n < MIN_PAIRS:
        raise BacktestError(f"{n} shared returns is too few to measure anything. Use a longer window or smaller bars.")

    lags = []
    half = group <= group[n // 2]
    tests = 2 * max_lag + 1
    for k in range(-max_lag, max_lag + 1):
        x = ra[k:] if k >= 0 else ra[:n + k]
        y = rb[:n - k] if k >= 0 else rb[-k:]
        gx, gy = (group[k:], group[:n - k]) if k >= 0 else (group[:n + k], group[-k:])
        same = np.ones(len(x), dtype=bool) if daily else gx == gy
        x, y, h = x[same], y[same], (half[k:] if k >= 0 else half[:n + k])[same]
        r = _corr(x, y)
        p = _p(r, len(x))
        lags.append({"lag": k, "n": int(len(x)), "corr": _round(r), "p_adjusted": _round(None if p is None else min(1.0, p * tests)),
                     "first_half": _round(_corr(x[h], y[h])), "second_half": _round(_corr(x[~h], y[~h]))})

    var = rb.var()
    beta = float(np.cov(ra, rb, ddof=0)[0, 1] / var) if var > 0 else None
    years = []
    year = np.array([d.year for d in days])[1:][ok]
    for y in np.unique(year):
        m = year == y
        years.append({"year": int(y), "returns": int(m.sum()), "corr": _round(_corr(ra[m], rb[m]))})
    # One return a day from the shared closes, for how the two move over a whole session.
    ends = np.flatnonzero(np.r_[day[1:] != day[:-1], True])
    da, db = np.diff(np.log(ca[ends])), np.diff(np.log(cb[ends]))
    same_bar = _corr(ra, rb)
    return {
        "returns": n, "sessions": len(shared), "first_session": shared[0].isoformat(), "last_session": shared[-1].isoformat(),
        "corr": _round(same_bar), "beta": _round(beta), "r_squared": _round(None if same_bar is None else same_bar ** 2),
        "daily_corr": _round(_corr(da, db)), "days": int(len(da)), "max_lag": max_lag, "tests": tests, "lags": lags, "years": years,
    }
