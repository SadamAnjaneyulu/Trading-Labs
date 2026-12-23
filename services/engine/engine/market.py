"""Alpha and beta of a trade list against buying and holding the instrument it traded.

Daily strategy return (net profit on the fixed capital, 0 on a day without trades) is regressed on the instrument's
close to close return over every session tested. alpha_pct is the intercept a year, beta the slope. alpha_t uses
Newey and West standard errors, so returns that lean on the day before do not make it look surer than it is. It is
one test: it does not count how many versions of the idea were tried.
"""
from __future__ import annotations

import math
from datetime import date

import numpy as np

from .trades import Trade, daily_map

MIN_SESSIONS = 30  # fewer returns than this say nothing about an intercept


def session_closes(b) -> tuple[list[date], np.ndarray]:
    _, last = b.session_bounds()
    return list(b.session_date), b.c[last].astype(float)


def market_fit(trades: list[Trade], days: list[date], closes: np.ndarray, capital: float,
               days_per_year: int) -> dict | None:
    """None when there is too little to fit: no trades, under MIN_SESSIONS returns, or a market that never moved.
    The first day only gives the close the next return is measured from."""
    if not trades or not capital > 0 or len(days) <= MIN_SESSIONS:
        return None
    closes = np.asarray(closes, dtype=float)
    if not (np.isfinite(closes).all() and (closes > 0).all()):
        return None
    market = closes[1:] / closes[:-1] - 1.0
    by_day = daily_map(trades)
    strategy = np.array([by_day.get(d, 0.0) for d in days[1:]]) / capital
    n = len(market)
    if not (np.ptp(market) > 0 and np.ptp(strategy) > 0):
        return None
    x = np.column_stack([np.ones(n), market])
    inverse = np.linalg.inv(x.T @ x)
    coef = inverse @ (x.T @ strategy)
    scores = x * (strategy - x @ coef)[:, None]
    spread = scores.T @ scores
    lags = int(4 * (n / 100) ** (2 / 9))
    for lag in range(1, lags + 1):
        cross = scores[lag:].T @ scores[:-lag]
        spread += (1 - lag / (lags + 1)) * (cross + cross.T)
    variance = float((inverse @ spread @ inverse)[0, 0]) * n / (n - 2)
    alpha, beta = float(coef[0]), float(coef[1])
    # A strategy that is the market plus nothing leaves only rounding noise, and a t of noise over noise means nothing.
    sure = variance > (1e-12 * float(np.std(strategy))) ** 2
    return {
        "alpha_pct": alpha * days_per_year * 100,
        "alpha_t": alpha / math.sqrt(variance) if sure else None,
        "beta": beta,
        "correlation": float(np.corrcoef(strategy, market)[0, 1]),
        "sessions": n,
    }
