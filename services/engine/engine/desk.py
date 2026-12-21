"""Read-only prop desk. Only information available before the split calibrates the model."""
from datetime import date

import numpy as np

from .trades import Trade, daily_map, daily_series_with_mask

WINDOWS = (10, 20, 30, 50, 100)
DRAWS = 10_000
PATHS = 2_000


def _depth(equity):
    # A loss on the first trade counts against the opening balance.
    return np.maximum(0, np.maximum.accumulate(equity, axis=-1)) - equity


def _benchmark(sample, actual):
    lo, mid, hi = np.percentile(sample, [5, 50, 95])
    rank = (np.mean(sample < actual) + 0.5 * np.mean(sample == actual)) if actual is not None else None
    return dict(low=lo, median=mid, high=hi, actual=actual, rank=rank)


def _states(depths, warning, critical):
    state = "normal"
    for depth in depths:
        if depth <= warning / 2:
            state = "normal"
        elif depth >= critical:
            state = "critical"
        elif state == "normal" and depth >= warning:
            state = "warning"
        yield state


def monitor(history: list[Trade], forward: list[Trade] | None, cutoff: date | None, seed: int):
    if (forward is None) == (cutoff is None):
        raise ValueError("Choose either a replay date or a forward trade list")
    if cutoff is not None:
        forward = [t for t in history if t.day >= cutoff]
        history = [t for t in history if t.day < cutoff]
    if not forward:
        raise ValueError("No trades in the monitoring period")
    if len(history) < 100:
        raise ValueError("Need at least 100 backtest trades before monitoring starts")
    if history[-1].day >= forward[0].day:
        raise ValueError("The forward list must start after the last backtest day")
    base = np.array([t.pnl for t in history], dtype=float)
    actual = np.array([t.pnl for t in forward], dtype=float)
    if not (np.any(base < 0) and np.any(base > 0)):
        raise ValueError("Calibration needs both wins and losses")
    paths = np.random.default_rng(seed).choice(base, (DRAWS, 100)).cumsum(axis=1)
    max_dd = np.maximum.accumulate(_depth(paths), axis=1)
    equity = actual.cumsum()
    depths = _depth(equity)
    windows = []
    for n in WINDOWS:
        pnl = actual[-n:].sum() if len(actual) >= n else None
        windows.append(dict(n=n, pnl=_benchmark(paths[:, n - 1], pnl),
                            drawdown=_benchmark(max_dd[:, n - 1], depths[-1])))
    warning, critical = (windows[i]["drawdown"]["high"] for i in (0, -1))
    if warning <= 0:
        raise ValueError("Too few losses to estimate a 10-trade warning level")
    events = []
    previous = "normal"
    for i, state in enumerate(_states(depths, warning, critical)):
        if state != previous:
            events.append(dict(trade=i + 1, day=forward[i].day.isoformat(), status=state, depth=depths[i]))
        previous = state

    # Rebase both the cone and the visible line. Alerts always use the complete monitored history.
    tail = actual[-100:].cumsum()
    bounds = np.percentile(paths[:PATHS, :len(tail)], [5, 25, 50, 75, 95], axis=0)
    curve = [dict(day=t.day.isoformat(), value=value, bands=bands.tolist())
             for t, value, bands in zip(forward[-100:], tail, bounds.T)]
    return dict(training=len(history), through=history[-1].day.isoformat(), start=forward[0].day.isoformat(),
                observed=len(actual), net=equity[-1], depth=depths[-1], worst=depths.max(),
                warning=warning, critical=critical, status=previous, changes=len(events), events=events[-20:][::-1],
                curve=curve, windows=windows, draws=DRAWS, paths=PATHS, seed=seed)


def allocate(lists: list[list[Trade]], weights: list[float], budget: float, cutoff: date, weekdays: bool):
    """Floor each standalone volatility allocation, then measure the basket on aligned dates."""
    maps = [daily_map(t for t in trades if t.day < cutoff) for trades in lists]
    if not all(maps):
        raise ValueError("Every strategy needs trades before the simulation start")
    start, end = max(map(min, maps)), min(map(max, maps))
    if start > end:
        raise ValueError("No shared calibration dates")
    columns, flags = zip(*(daily_series_with_mask([m], start, end, False) for m in maps))
    matrix = np.column_stack(columns)
    if weekdays:
        keep = ((np.arange(len(matrix)) + start.weekday()) % 7 < 5) | np.any(flags, axis=0)
        matrix = matrix[keep]
    if len(matrix) < 20:
        raise ValueError("Need at least 20 shared calibration days")
    sd = matrix.std(axis=0, ddof=1)
    if np.any(sd <= 0):
        raise ValueError("Every strategy needs nonzero daily variation on shared dates")
    share = np.array(weights) / sum(weights)
    sizes = np.floor(budget * share / sd)
    if np.any(sizes > 1000):
        raise ValueError("A size exceeds the Prop sim limit of 1,000 units. Reduce the budget.")
    portfolio = matrix @ sizes
    return dict(start=start.isoformat(), end=end.isoformat(), days=len(matrix),
                volatility=portfolio.std(ddof=1), worst=_depth(portfolio.cumsum()).max(),
                correlation=np.atleast_2d(np.corrcoef(matrix.T)).tolist(),
                rows=[dict(share=w, volatility=v, units=int(n), used=v*n) for w, v, n in zip(share, sd, sizes)])
