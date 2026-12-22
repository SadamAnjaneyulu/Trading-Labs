"""The quantitative read of the next session, from stored bars. Each method is tested walking forward on the
same series: a forecast for a day is worked out from earlier days only, then compared with what happened.
None of it is a signal, and costs are not taken off anything."""
from __future__ import annotations

import math

import numpy as np

from .funded import wilson

WINDOWS = {1: "1 day", 3: "3 days", 5: "1 week", 21: "1 month", 63: "3 months"}
HAR_START = 23          # sessions before the monthly average and one lag exist
HAR_WARM = 60           # sessions fitted before the first forecast is scored
EWMA = 0.94
REACH = (0.5, 0.25, 0.10)


def day_variance(s) -> tuple[np.ndarray, np.ndarray]:
    """(variance, overnight gap) of every session, in log returns squared and log returns. The variance is the
    squared intraday moves plus the squared gap from the last close."""
    var, gap = np.zeros(s.n), np.zeros(s.n)
    for i, r in enumerate(s.rows):
        moves = np.diff(np.log(np.r_[s.o5[r[0]], s.c5[r]]))
        gap[i] = math.log(s.o5[r[0]] / s.C[i - 1]) if i else 0.0
        var[i] = float(moves @ moves) + gap[i] ** 2
    return np.maximum(var, 1e-12), gap


def har_forecast(var: np.ndarray, implied: np.ndarray | None = None) -> np.ndarray:
    """Corsi's HAR model in logs: tomorrow's variance from yesterday's, the last week's and the last month's
    average, plus the implied variance at yesterday's close where it is known. Refitted every day on earlier
    days only. Index len(var) is the next session. NaN until there is enough history."""
    n = len(var)
    y = np.log(var)
    X = np.full((n + 1, 4 if implied is None else 5), np.nan)
    for t in range(22, n + 1):
        row = [1.0, y[t - 1], math.log(var[t - 5:t].mean()), math.log(var[t - 22:t].mean())]
        if implied is not None:
            row.append(math.log(implied[t - 1]) if np.isfinite(implied[t - 1]) and implied[t - 1] > 0 else math.nan)
        X[t] = row
    out = np.full(n + 1, np.nan)
    known = np.isfinite(X[:n]).all(axis=1)
    known[:HAR_START] = False
    for t in range(HAR_START, n + 1):
        use = known[:t]
        if use.sum() < HAR_WARM or not np.isfinite(X[t]).all():
            continue
        A, b = X[:t][use], y[:t][use]
        beta = np.linalg.lstsq(A, b, rcond=None)[0]
        spread = float(np.var(b - A @ beta))
        out[t] = math.exp(float(X[t] @ beta) + spread / 2)      # back from logs to a variance
    return out


def simple_forecasts(var: np.ndarray) -> dict[str, np.ndarray]:
    """The forecasts HAR has to beat. Index len(var) is the next session."""
    n = len(var)
    last, month, ewma = (np.full(n + 1, np.nan) for _ in range(3))
    level = var[:20].mean()
    for t in range(20, n + 1):
        last[t], month[t], ewma[t] = var[t - 1], var[max(0, t - 22):t].mean(), level
        if t < n:
            level = EWMA * level + (1 - EWMA) * var[t]
    return {"Exponential average": ewma, "Last month's average": month, "Same as yesterday": last}


def qlike(actual: np.ndarray, forecast: np.ndarray) -> np.ndarray:
    """The usual score for a variance forecast. Zero is perfect, smaller is better."""
    ratio = actual / forecast
    return ratio - np.log(ratio) - 1


def _one_sided(z: float) -> float:
    return 0.5 * math.erfc(z / math.sqrt(2))


def volatility(s, var: np.ndarray, implied: np.ndarray | None, per_year: int) -> tuple[dict, np.ndarray]:
    """The forecast used for tomorrow, scored against simpler ones on the same days. Returns it too."""
    har = har_forecast(var, implied)
    if implied is not None and not np.isfinite(har[s.n]):
        implied, har = None, har_forecast(var)
    others = simple_forecasts(var)
    if implied is not None:
        others = {"HAR without implied volatility": har_forecast(var)} | others
    days = np.flatnonzero(np.isfinite(har[:s.n]))
    if not len(days) or not np.isfinite(har[s.n]):
        raise ValueError(f"A volatility forecast needs about {HAR_START + HAR_WARM} complete sessions.")
    ours = qlike(var[days], har[days])
    rows = []
    for name, forecast in others.items():
        theirs = qlike(var[days], forecast[days])
        gain = theirs - ours
        sd = float(gain.std(ddof=1)) if len(gain) > 1 else 0.0
        p = _one_sided(float(gain.mean()) / (sd / math.sqrt(len(gain)))) if sd > 0 else 1.0
        rows.append({"name": name, "error": float(theirs.mean()), "p": p, "beaten": bool(p < 0.05 / len(others))})
    sigma = np.sqrt(har)
    past = sigma[days][-per_year:]
    return {
        "model": "HAR with implied volatility" if implied is not None else "HAR",
        "move": float(sigma[s.n]), "annual": float(sigma[s.n] * math.sqrt(per_year)),
        "usual": float(np.median(past)), "rank": float((past <= sigma[s.n]).mean()), "rank_of": int(len(past)),
        "scored": int(len(days)), "error": float(ours.mean()), "against": rows,
    }, sigma


def reach_levels(s, sigma: np.ndarray) -> dict:
    """Prices that the next session reaches with a stated chance. Past highs and lows are measured from the
    close before, in units of that day's forecast move; their quantiles are scaled by tomorrow's forecast."""
    days = np.flatnonzero(np.isfinite(sigma[:s.n]) & (np.arange(s.n) > 0))
    base = s.C[days - 1]
    up = np.log(s.H[days] / base) / sigma[days]
    down = np.log(base / s.L[days]) / sigma[days]
    now, close = float(sigma[s.n]), float(s.C[-1])
    rows = []
    for side, x, sign in (("above", up, 1), ("below", down, -1)):
        for p in (REACH if sign == 1 else REACH[::-1]):
            # Walking forward: the multiple worked out from earlier days, then whether that day reached it.
            hits = np.array([x[i] >= np.quantile(x[:i], 1 - p) for i in range(HAR_WARM, len(x))])
            of, k = len(hits), int(hits.sum())
            lo, hi = wilson(k / of, of) if of else (None, None)
            q = float(np.quantile(x, 1 - p))
            rows.append({"side": side, "chance": p, "price": float(close * math.exp(sign * q * now)),
                         "move": float(math.expm1(sign * q * now)), "multiple": q,
                         "reached": k, "of": of, "low": lo, "high": hi,
                         "held": None if not of else bool(lo <= p <= hi)})
    return {"days": int(len(days)), "rows": sorted(rows, key=lambda r: -r["price"])}


def implied_read(s, vix: np.ndarray | None) -> dict | None:
    """The one day move India VIX prices in, and how often the close stayed inside it."""
    if vix is None or not np.isfinite(vix[s.n - 1]):
        return None
    move = vix / 100 / math.sqrt(252)
    days = np.flatnonzero(np.isfinite(vix[:s.n - 1])) + 1
    inside = int((np.abs(np.log(s.C[days] / s.C[days - 1])) <= move[days - 1]).sum())
    return {"vix": float(vix[s.n - 1]), "move": float(move[s.n - 1]), "inside": inside, "of": int(len(days))}


def _coin(k: int, n: int) -> float:
    """The chance of `k` or more heads in `n` fair tosses."""
    if not n:
        return 1.0
    logs = [math.lgamma(n + 1) - math.lgamma(i + 1) - math.lgamma(n - i + 1) for i in range(k, n + 1)]
    return min(1.0, float(sum(math.exp(x - n * math.log(2)) for x in logs)))


def intraday_momentum(s, step: int) -> list[dict]:
    """Two published effects: the first half hour (Gao and others, 2018) and the day up to the last half hour
    (Baltussen and others, 2021) pointing the way of the last half hour."""
    half = 30 // step
    first, rest, last = [], [], []
    for i in range(1, s.n):
        r = s.rows[i]
        if len(r) < 3 * half:
            continue
        before, cut = s.C[i - 1], s.c5[r[-half - 1]]
        first.append(math.log(s.c5[r[half - 1]] / before))
        rest.append(math.log(cut / before))
        last.append(math.log(s.C[i] / cut))
    last = np.array(last)
    out = []
    for name, signal in (("First half hour, from the last close", np.array(first)), ("The day until the last half hour", np.array(rest))):
        use = (signal != 0) & (last != 0)
        n = int(use.sum())
        along = np.sign(signal[use]) * last[use]
        k = int((along > 0).sum())
        lo, hi = wilson(k / n, n) if n else (None, None)
        p = _coin(k, n)
        out.append({"name": name, "k": k, "n": n, "p": k / n if n else None, "low": lo, "high": hi,
                    "gain_bps": float(along.mean() * 1e4) if n else None, "luck": p, "better": bool(p < 0.05 / 2)})
    return out


def gap_study(s, gap: np.ndarray, sigma: np.ndarray) -> list[dict]:
    """What opening gaps of three sizes did by the close. Size is measured against the forecast move."""
    days = np.flatnonzero(np.isfinite(sigma[:s.n]) & (gap != 0))
    size = np.abs(gap[days]) / sigma[days]
    out = []
    for name, lo, hi in (("Small gap", 0.0, 0.25), ("Medium gap", 0.25, 0.75), ("Large gap", 0.75, math.inf)):
        d = days[(size >= lo) & (size < hi)]
        up = gap[d] > 0
        on = int(((s.C[d] > s.O[d]) == up).sum())
        back = int(np.where(up, s.L[d] <= s.C[d - 1], s.H[d] >= s.C[d - 1]).sum()) if len(d) else 0
        out.append({"name": name, "from": lo, "to": None if math.isinf(hi) else hi, "n": int(len(d)), "carried": on, "filled": back})
    return out


def window_read(s, var: np.ndarray, k: int, per_year: int) -> dict:
    """What the last `k` sessions did, ranked against every earlier run of `k` sessions."""
    ends = np.arange(k, s.n)                                    # the last session of each run
    base = s.C[ends - k]
    highs = np.lib.stride_tricks.sliding_window_view(s.H, k)[1:].max(axis=1)
    lows = np.lib.stride_tricks.sliding_window_view(s.L, k)[1:].min(axis=1)
    vol = np.sqrt(np.lib.stride_tricks.sliding_window_view(var, k)[1:].mean(axis=1) * per_year)
    width = (highs - lows) / base
    change = s.C[ends] / base - 1
    top, bottom = highs[-1], lows[-1]
    path = np.abs(np.diff(s.C[s.n - 1 - k:])).sum()
    return {
        "sessions": k, "name": WINDOWS.get(k, f"{k} days"), "from": s.dates[s.n - k], "to": s.dates[s.n - 1],
        "high": float(top), "low": float(bottom), "change": float(change[-1]),
        "change_rank": float((change <= change[-1]).mean()), "width": float(width[-1]),
        "width_rank": float((width <= width[-1]).mean()), "vol": float(vol[-1]), "vol_rank": float((vol <= vol[-1]).mean()),
        "runs": int(len(ends)), "close_at": float((s.C[-1] - bottom) / (top - bottom)) if top > bottom else 0.5,
        "straightness": float(abs(s.C[-1] - base[-1]) / path) if k > 1 and path > 0 else None,
    }
