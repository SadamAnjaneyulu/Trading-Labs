"""India VIX against what the index did next.

VIX at the close of a day is the option market's price of the index's volatility over the next 30 calendar days,
about 21 sessions. Realised volatility is the root of the mean squared log close to close return over the next 21
sessions, at 252 sessions a year. The caller passes only sessions before any held back window, so no figure here
reads it. Neighbouring windows share 20 of their 21 days, so the range on the average gap uses Newey and West
standard errors, and the number of separate windows is reported beside the number of days.
"""
from __future__ import annotations

import math

import numpy as np

HORIZON = 21
HOLE_DAYS = 7  # more calendar days than this between two stored sessions means sessions are missing
MIN_DAYS = 60
MIN_SEPARATE = 10  # separate windows needed before a range is put on an average


def mean_range(x: np.ndarray, lags: int) -> tuple[float, float]:
    """95% range of the average of a series whose neighbours lean on each other."""
    n = len(x)
    e = x - x.mean()
    spread = float(e @ e) / n
    for lag in range(1, lags + 1):
        spread += 2 * (1 - lag / (lags + 1)) * float(e[lag:] @ e[:-lag]) / n
    half = 1.96 * math.sqrt(max(spread, 0.0) / n)
    return float(x.mean()) - half, float(x.mean()) + half


def compare(dates: list[str], closes, vix, horizon: int = HORIZON) -> dict:
    """`dates`, `closes` and `vix` line up, one per session, oldest first. A missing VIX close is nan."""
    c, v = np.asarray(closes, dtype=float), np.asarray(vix, dtype=float)
    hole = np.diff(np.array(dates, dtype="datetime64[D]")).astype(int) > HOLE_DAYS
    step = np.diff(np.log(c))  # step[i] runs from session i to i + 1
    days, implied, realised, inside, skipped = [], [], [], [], 0
    for t in range(len(c) - horizon):
        if not (np.isfinite(v[t]) and v[t] > 0):
            continue
        if hole[t:t + horizon].any():
            skipped += 1
            continue
        window = step[t:t + horizon]
        days.append(dates[t])
        implied.append(v[t])
        realised.append(math.sqrt(252 / horizon * float(window @ window)) * 100)
        inside.append(abs(float(window.sum())) <= v[t] / 100 * math.sqrt(horizon / 252))
    if len(days) < MIN_DAYS:
        raise ValueError(f"This needs at least {MIN_DAYS} days with India VIX and {horizon} sessions after them; {len(days)} are stored.")
    implied, realised, inside = np.array(implied), np.array(realised), np.array(inside)
    gap = implied - realised
    low, high = mean_range(gap, 2 * horizon) if len(gap) >= MIN_SEPARATE * horizon else (None, None)
    worst = int(np.argmin(gap))

    def part(name: str, keep: np.ndarray) -> dict:
        n = int(keep.sum())
        return {
            "name": name, "days": n,
            "from_vix": float(implied[keep].min()) if n else None, "to_vix": float(implied[keep].max()) if n else None,
            "vix": float(implied[keep].mean()) if n else None, "realised": float(realised[keep].mean()) if n else None,
            "higher": int((gap[keep] > 0).sum()), "inside": int(inside[keep].sum()),
        }

    first, second = np.quantile(implied, [1 / 3, 2 / 3])
    return {
        "horizon": horizon, "from": days[0], "to": days[-1], "separate": len(days) // horizon, "skipped": skipped,
        "gap": float(gap.mean()), "gap_low": low, "gap_high": high,
        "all": part("All days", np.ones(len(days), dtype=bool)),
        "levels": [part("Lowest third of VIX", implied < first), part("Middle third", (implied >= first) & (implied < second)),
                   part("Highest third", implied >= second)],
        "worst": {"date": days[worst], "vix": float(implied[worst]), "realised": float(realised[worst])},
        "series": {"dates": days, "vix": [round(float(x), 2) for x in implied], "realised": [round(float(x), 2) for x in realised]},
    }
