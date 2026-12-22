"""Deeper statistics, kept apart from the seven desk metrics.

Strategy side (one combination's trades):
- Sortino: mean daily return over the root mean square of the negative days, annualised. Daily
  calendar from the first to the last trade day, flat days kept as 0, return = P&L / capital.
- Skew and excess kurtosis of those daily returns and of the trade P&Ls (fat tails show as kurtosis > 0).
- Kelly: win/loss form W - (1 - W) / R, R = mean win / mean loss, the fraction of capital to risk per
  trade on a fixed odds bet; and the continuous form mean / variance of daily returns, the leverage on
  the current size that maximises log growth. Both assume the past distribution holds; full Kelly is
  rarely traded.
- Beta and correlation of the strategy's session P&L (on capital) to the instrument's session close to
  close return, over the sessions from the first trade to the last.

Market side (prices, no strategy):
- Hurst exponent from the scaling of the standard deviation of lagged log price differences with the
  lag: 0.5 random walk, below mean reverting, above trending.
- Lo and MacKinlay variance ratio for each lag q with the heteroskedasticity robust z statistic.
- Half life of mean reversion from regressing the change in log price on its last level. The slope's
  t statistic is a Dickey Fuller statistic and does not follow the normal table.
"""
from __future__ import annotations

import math
from datetime import date

import numpy as np

from .backtest import SEVEN, BacktestError, Bars, Execution, expand_grid, head_bars, simulate, MAX_WORK
from .metrics import compute_metrics
from .trades import Trade, daily_map, daily_series, date_range

MAX_TRADES_RETURNED = 5000


def _f(x) -> float | None:
    return None if x is None or not math.isfinite(float(x)) else round(float(x), 6)


def _moments(x: np.ndarray) -> tuple[float | None, float | None]:
    if len(x) < 3:
        return None, None
    sd = x.std(ddof=0)
    if sd == 0:
        return None, None
    z = (x - x.mean()) / sd
    return _f((z ** 3).mean()), _f((z ** 4).mean() - 3.0)


def session_closes(b: Bars) -> tuple[list[date], np.ndarray]:
    _, last = b.session_bounds()
    return list(b.session_date), b.c[last].astype(float)


def strategy_stats(trades: list[Trade], b: Bars, capital: float, days_per_year: int) -> dict:
    if not trades:
        return {"trades": 0}
    pnl = np.array([t.pnl for t in trades], dtype=float)
    start, end = date_range(trades)
    r = daily_series([daily_map(trades)], start, end, skip_weekends=days_per_year == 252) / capital
    down = np.sqrt(np.mean(np.minimum(r, 0.0) ** 2)) if len(r) else 0.0
    sortino = r.mean() / down * math.sqrt(days_per_year) if down > 0 else None
    d_skew, d_kurt = _moments(r)
    t_skew, t_kurt = _moments(pnl)

    wins, losses = pnl[pnl > 0], pnl[pnl < 0]
    w = len(wins) / len(pnl)
    kelly_wl = None
    if len(wins) and len(losses):
        ratio = wins.mean() / -losses.mean()
        kelly_wl = w - (1 - w) / ratio
    var = r.var(ddof=1) if len(r) > 1 else 0.0
    kelly_lev = r.mean() / var if var > 0 else None

    days, closes = session_closes(b)
    idx = {d: i for i, d in enumerate(days)}
    lo, hi = idx.get(start), idx.get(end)
    beta = corr = None
    n_beta = 0
    if lo is not None and hi is not None and hi - lo >= 2:
        sess = days[lo + 1: hi + 1]
        mkt = closes[lo + 1: hi + 1] / closes[lo: hi] - 1.0
        dm = daily_map(trades)
        strat = np.array([dm.get(d, 0.0) for d in sess]) / capital
        n_beta = len(sess)
        vm = mkt.var(ddof=1)
        if vm > 0:
            beta = np.cov(strat, mkt, ddof=1)[0, 1] / vm
            ss = strat.std(ddof=1)
            corr = np.corrcoef(strat, mkt)[0, 1] if ss > 0 else None
    return {
        "trades": len(pnl),
        "days": len(r),
        "sortino": _f(sortino),
        "daily_skew": d_skew, "daily_excess_kurtosis": d_kurt,
        "trade_skew": t_skew, "trade_excess_kurtosis": t_kurt,
        "worst_day_pct": _f(r.min() * 100) if len(r) else None, "best_day_pct": _f(r.max() * 100) if len(r) else None,
        "kelly_win_loss": _f(kelly_wl), "kelly_leverage": _f(kelly_lev),
        "beta": _f(beta), "correlation": _f(corr), "beta_sessions": n_beta,
    }


def deep_backtest(template: str, params: dict, b: Bars, ex: Execution, is_end: date | None = None) -> dict:
    """One combination with its deeper statistics. With is_end, only trades whose exit session is on or before it
    count, the in sample split that validate_grid uses, so the out of sample window is not looked at again."""
    combos = expand_grid(template, params)
    if len(combos) != 1:
        raise BacktestError("Deeper statistics are for one combination: give a single value for every parameter.")
    if b.n > MAX_WORK:
        raise BacktestError("Too many bars for one run. Narrow the dates.")
    if is_end is not None:
        # The bars stop at the cutoff, as in validate_grid: a position still open there is closed at that price.
        sessions = sum(d <= is_end for d in b.session_date)
        if not sessions:
            raise BacktestError("No session on or before is_end.")
        b = head_bars(b, sessions)
    first, last = b.session_bounds()
    tr, reasons, ambiguous = simulate(template, combos[0], b, ex, first, last, {})
    trades = [t for t, _ in tr]
    # Backtests and validations measure Sharpe and trades per day over every session tested, so this must too.
    window = (b.session_date[0], b.session_date[-1])
    m = compute_metrics(trades, ex.capital, ex.days_per_year, 1, window=window) if trades else None
    md = m.to_dict() if m else None
    return {
        "template": template, "params": combos[0], "bars": b.n,
        "metrics": {k: (md[k] if md else (0 if k == "total_trades" else None)) for k in SEVEN},
        "exit_reasons": reasons, "ambiguous_bars": ambiguous,
        "deep": strategy_stats(trades, b, ex.capital, ex.days_per_year),
        "trades": [d for _, d in tr[:MAX_TRADES_RETURNED]], "total_trades": len(trades),
    }


def hurst(x: np.ndarray, max_lag: int) -> float | None:
    lags = np.arange(2, max_lag + 1)
    tau = np.array([np.std(x[k:] - x[:-k]) for k in lags])
    ok = tau > 0
    if ok.sum() < 3:
        return None
    return float(np.polyfit(np.log(lags[ok]), np.log(tau[ok]), 1)[0])


def variance_ratio(x: np.ndarray, q: int) -> dict:
    r = np.diff(x)
    n = len(r)
    if q < 2 or n <= 2 * q:
        return {"q": q, "ratio": None, "z": None, "p_value": None}
    mu = r.mean()
    dev = r - mu
    s2a = (dev ** 2).sum() / (n - 1)
    m = q * (n - q + 1) * (1 - q / n)
    rq = x[q:] - x[:-q]
    s2c = ((rq - q * mu) ** 2).sum() / m
    if s2a <= 0:
        return {"q": q, "ratio": None, "z": None, "p_value": None}
    vr = s2c / s2a
    den = (dev ** 2).sum() ** 2
    theta = 0.0
    for j in range(1, q):
        delta = n * ((dev[j:] ** 2) * (dev[:-j] ** 2)).sum() / den
        theta += (2 * (q - j) / q) ** 2 * delta
    z = math.sqrt(n) * (vr - 1) / math.sqrt(theta) if theta > 0 else None
    p = math.erfc(abs(z) / math.sqrt(2)) if z is not None else None
    return {"q": q, "ratio": _f(vr), "z": _f(z), "p_value": _f(p)}


def half_life(x: np.ndarray) -> dict:
    y, dy = x[:-1], np.diff(x)
    if len(y) < 10:
        return {"slope": None, "t_stat": None, "half_life": None}
    X = np.column_stack([np.ones_like(y), y])
    coef, *_ = np.linalg.lstsq(X, dy, rcond=None)
    resid = dy - X @ coef
    dof = len(y) - 2
    s2 = (resid ** 2).sum() / dof
    cov = s2 * np.linalg.inv(X.T @ X)
    b = coef[1]
    t = b / math.sqrt(cov[1, 1]) if cov[1, 1] > 0 else None
    hl = -math.log(2) / math.log(1 + b) if -1 < b < 0 else None
    return {"slope": _f(b), "t_stat": _f(t), "half_life": _f(hl)}


def series_stats(b: Bars, level: str, max_lag: int, vr_lags: list[int]) -> dict:
    if level == "sessions":
        _, px = session_closes(b)
    else:
        px = b.c.astype(float)
    if (px <= 0).any():
        raise BacktestError("Prices must be positive for log price statistics.")
    x = np.log(px)
    if len(x) < max(4 * max_lag, 30):
        raise BacktestError(f"{len(x)} prices is too few for max_lag {max_lag}; use a longer window or a smaller lag.")
    return {
        "level": level, "points": len(x), "max_lag": max_lag,
        "hurst": _f(hurst(x, max_lag)),
        "variance_ratios": [variance_ratio(x, q) for q in vr_lags],
        "half_life": {**half_life(x), "unit": "sessions" if level == "sessions" else "bars"},
    }
