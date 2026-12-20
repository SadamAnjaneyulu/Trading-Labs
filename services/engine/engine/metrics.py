"""Desk metrics plus selection bias (PSR / DSR) and fragility checks."""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass

import numpy as np
from .stats import norm_cdf, norm_ppf

from .trades import Trade, daily_map, daily_series, date_range

EULER_GAMMA = 0.5772156649015329


@dataclass
class Metrics:
    total_trades: int
    win_rate: float          # %
    profit_factor: float     # inf when no losing trades
    sharpe: float            # annualised, daily P&L / capital
    return_pct: float        # net P&L / capital, no compounding
    max_drawdown_pct: float  # (peak - equity) / peak on the fixed capital equity curve, trade by trade
    max_drawdown_usd: float  # peak - equity in account currency, what prop firm limits measure
    trades_per_day: float
    days: int
    skew: float
    kurtosis: float          # non excess
    psr: float               # P(true SR > 0)
    null_best_sharpe: float  # expected max annual Sharpe of N trials under the null
    dsr: float               # P(true SR > null_best_sharpe)
    top1_share: float
    top5_share: float
    top10_share: float
    longest_win_streak: int
    longest_loss_streak: int
    avg_win: float
    avg_loss: float
    net_pnl: float

    def to_dict(self) -> dict:
        """JSON safe: every non finite float becomes None. An infinite profit factor (no losing
        trades) is flagged separately so the UI can show it."""
        d = asdict(self)
        out = {k: (None if isinstance(v, float) and not math.isfinite(v) else v) for k, v in d.items()}
        out["profit_factor_infinite"] = self.profit_factor == math.inf
        return out


def expected_max_sharpe(n_trials: int, trial_sd_per_period: float) -> float:
    """Bailey & Lopez de Prado expected maximum Sharpe of N independent trials under a zero mean null."""
    if n_trials <= 1:
        return 0.0
    return trial_sd_per_period * (
        (1 - EULER_GAMMA) * norm_ppf(1 - 1 / n_trials) + EULER_GAMMA * norm_ppf(1 - 1 / (n_trials * math.e))
    )


def probabilistic_sharpe(sr: float, sr0: float, t: int, skew: float, kurt: float) -> float:
    den = 1 - skew * sr + (kurt - 1) / 4 * sr * sr
    if t < 2 or den <= 0:
        return float("nan")
    return norm_cdf((sr - sr0) * math.sqrt(t - 1) / math.sqrt(den))


def compute_metrics(trades: list[Trade], capital: float, days_per_year: int = 252,
                    n_trials: int = 1, trial_sharpe_sd_annual: float = 0.5,
                    window: tuple | None = None) -> Metrics | None:
    """window = (first_day, last_day) widens the daily series to a test period (for example an in sample
    or out of sample window), so days without trades at its edges still count. Without it the series
    runs from the first trade to the last."""
    n = len(trades)
    if n == 0 or not capital > 0:
        return None
    pnl = np.array([t.pnl for t in trades])
    wins, losses = pnl[pnl > 0], pnl[pnl < 0]
    gw, gl = wins.sum(), losses.sum()
    pf = gw / -gl if gl < 0 else (math.inf if gw > 0 else float("nan"))
    total = float(pnl.sum())

    start, end = date_range(trades)
    if window is not None:
        start, end = min(start, window[0]), max(end, window[1])
    rets = daily_series([daily_map(trades)], start, end, skip_weekends=days_per_year == 252) / capital
    t = len(rets)
    if t == 0:
        return None
    mu = rets.mean()
    sd = rets.std(ddof=1) if t > 1 else 0.0
    sdp = rets.std(ddof=0)
    skew = float(((rets - mu) ** 3).mean() / sdp ** 3) if sdp > 0 else 0.0
    kurt = float(((rets - mu) ** 4).mean() / sdp ** 4) if sdp > 0 else 3.0
    srp = mu / sd if sd > 0 else float("nan")  # zero variance: Sharpe undefined, reported as None

    eq = capital + np.cumsum(pnl)
    peak = np.maximum.accumulate(np.concatenate([[capital], eq]))[1:]
    mdd = float(((peak - eq) / peak).max())
    mdd_usd = float((peak - eq).max())

    sr_star = expected_max_sharpe(max(1, int(n_trials)), trial_sharpe_sd_annual / math.sqrt(days_per_year))

    srt = np.sort(pnl)[::-1]

    def top(k: int) -> float:
        return float(srt[:k].sum() / total * 100) if total > 0 else float("nan")

    def streaks() -> tuple[int, int]:
        cw = cl = mw = ml = 0
        for x in pnl:
            if x > 0:
                cw, cl = cw + 1, 0
            elif x < 0:
                cl, cw = cl + 1, 0
            else:
                cw = cl = 0
            mw, ml = max(mw, cw), max(ml, cl)
        return mw, ml

    mw, ml = streaks()
    return Metrics(
        total_trades=n, win_rate=len(wins) / n * 100, profit_factor=float(pf),
        sharpe=float(srp * math.sqrt(days_per_year)), return_pct=total / capital * 100,
        max_drawdown_pct=mdd * 100, max_drawdown_usd=mdd_usd, trades_per_day=n / t, days=t, skew=skew, kurtosis=kurt,
        psr=probabilistic_sharpe(srp, 0.0, t, skew, kurt),
        null_best_sharpe=sr_star * math.sqrt(days_per_year),
        dsr=probabilistic_sharpe(srp, sr_star, t, skew, kurt),
        top1_share=top(1), top5_share=top(5), top10_share=top(10),
        longest_win_streak=mw, longest_loss_streak=ml,
        avg_win=float(wins.mean()) if len(wins) else 0.0,
        avg_loss=float(losses.mean()) if len(losses) else 0.0, net_pnl=total,
    )
