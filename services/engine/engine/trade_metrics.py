"""The seven backtest metrics, with one fixed definition each. Pure numpy and pandas, so the agent's code runs
the very same function in its sandbox (pysandbox puts it there as metrics()).

Every trade is one unit (one option or one index unit), no compounding.
  total_trades     trades taken
  win_rate         % of trades with a profit above 0 after costs
  profit_factor    sum of profits / sum of losses, each as a % of its base like the return (None when nothing
                   lost), so it always agrees in sign with the return and Sharpe
  sharpe           mean / standard deviation of the daily return, times sqrt(252); every trading session in the
                   range counts, a session without a trade as 0
  return_pct       sum of each trade's profit as a % of its base (the index value at entry, unless a capital is
                   given), so it is a % of the money behind one unit
  max_drawdown_pct largest fall of the cumulative return from its high, the start (0) included, in % points
  trades_per_day   trades / trading sessions in the range
Also total_points and max_drawdown_points, the same in index points, and, when the trades carry gross_points,
return_before_costs_pct."""
import math

import numpy as np
import pandas as pd


def metrics(trades, sessions):
    """trades: DataFrame with day, pnl_points and base (points behind one unit: the index at entry, or a capital).
    sessions: every trading day in the tested range. Returns a dict of the metrics."""
    t = pd.DataFrame(trades)
    days = pd.Index(pd.to_datetime(pd.Series(list(sessions))).dt.date.unique()).sort_values()
    n = len(t)
    out = {"total_trades": n, "sessions": len(days)}
    if n == 0:
        return out | {"win_rate": None, "profit_factor": None, "sharpe": None, "return_pct": 0.0,
                      "max_drawdown_pct": 0.0, "trades_per_day": 0.0, "total_points": 0.0, "max_drawdown_points": 0.0}
    pnl = t["pnl_points"].astype(float)
    ret = pnl / t["base"].astype(float) * 100
    gains, losses = ret[ret > 0].sum(), -ret[ret < 0].sum()
    day = pd.to_datetime(t["day"]).dt.date
    daily = ret.groupby(day.values).sum().reindex(days, fill_value=0.0)
    sd = daily.std(ddof=1)
    eq = daily.cumsum()
    dd = (np.maximum.accumulate(np.r_[0.0, eq.values]) - np.r_[0.0, eq.values]).max()
    eq_pts = pnl.groupby(day.values).sum().reindex(days, fill_value=0.0).cumsum()
    dd_pts = (np.maximum.accumulate(np.r_[0.0, eq_pts.values]) - np.r_[0.0, eq_pts.values]).max()
    if "gross_points" in t:
        out["return_before_costs_pct"] = float((t["gross_points"].astype(float) / t["base"].astype(float)).sum() * 100)
    return out | {
        "win_rate": float((pnl > 0).mean() * 100),
        "profit_factor": float(gains / losses) if losses > 0 else None,
        "sharpe": float(daily.mean() / sd * math.sqrt(252)) if len(days) > 1 and sd > 0 else None,
        "return_pct": float(ret.sum()),
        "max_drawdown_pct": float(dd),
        "trades_per_day": float(n / len(days)) if len(days) else None,
        "total_points": float(pnl.sum()),
        "max_drawdown_points": float(dd_pts),
    }
