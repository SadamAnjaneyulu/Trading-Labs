"""Why did the ridge line of nse_ml_study earn in the first half of its forecast days and lose in the second?

Exploratory, on the days that study already scored (to 13 Nov 2024). Nothing here is a test: anything it suggests is
a hypothesis, and the days it came from cannot prove it. Same rows, same walk, same model. Prints totals only.

Run: python -m engine.nse_ml_diagnose
"""
from __future__ import annotations

import json

import numpy as np

from .lake import Lake
from .ml_study import RIDGE
from .nse_ml_study import COST, FEATURES, STEP, TRAIN, load, near, ridge, table, walk


def part(call: np.ndarray, gain: np.ndarray, pick: np.ndarray) -> dict:
    """Trades, share right and percent of price per trade before and after cost."""
    n = int(pick.sum())
    if not n:
        return {"trades": 0}
    g = call[pick] * gain[pick]
    return {"trades": n, "right": round(float((g > 0).mean()), 3), "gross_pct": round(float(g.mean() * 100), 4),
            "net_pct": round(float((g.mean() - COST) * 100), 4)}


def weights(X: np.ndarray, y: np.ndarray) -> np.ndarray:
    spread = X.std(axis=0)
    Z = (X - X.mean(axis=0)) / np.where(spread > 0, spread, 1.0)
    return np.linalg.solve(Z.T @ Z + RIDGE * np.eye(Z.shape[1]), Z.T @ (y - y.mean()))


def diagnose(rows: list[dict], gap: np.ndarray, train: int = TRAIN, step: int = STEP) -> dict:
    """`gap` is each row's overnight move into the session traded, on the contract traded."""
    X = np.array([r["x"] for r in rows], dtype=float)
    move, open_ = (np.array([r[k] for r in rows], dtype=float) for k in ("move", "open"))
    ret = move / open_
    test = np.arange(len(rows)) >= train
    forecast = walk(X, np.sign(ret), ridge, train, step)[test]
    call, gain, night = np.where(forecast >= 0, 1.0, -1.0), ret[test], gap[test]
    n = len(call)
    first = np.arange(n) < n // 2
    halves = {"first": first, "second": ~first}
    years = np.array([r["date"].year for r in rows])[test]
    strength = np.abs(forecast)
    cuts = np.quantile(strength, [0.2, 0.4, 0.6, 0.8])
    fifth = np.searchsorted(cuts, strength, side="right")
    out = {"forecast": n, "second_half_from": rows[train + n // 2]["date"].isoformat(),
           "by_year": {str(y): part(call, gain, years == y) for y in sorted(set(years.tolist()))},
           "by_strength_fifth_weakest_first": {
               h: [part(call, gain, pick & (fifth == k)) for k in range(5)] for h, pick in halves.items()},
           "by_side": {h: {"long": part(call, gain, pick & (call > 0)), "short": part(call, gain, pick & (call < 0))}
                       for h, pick in halves.items()}}
    real = np.isfinite(night)
    out["call_in_overnight_gap_pct_per_day"] = {
        h: round(float((call[pick & real] * night[pick & real]).mean() * 100), 4) for h, pick in halves.items()}
    best = np.sort(call * gain)[::-1]
    out["gross_pct_sum"] = {"all": round(float(best.sum() * 100), 1), "best_10_trades": round(float(best[:10].sum() * 100), 1),
                            "best_30_trades": round(float(best[:30].sum() * 100), 1)}
    index = np.flatnonzero(test)
    blocks = np.array([weights(X[:s - 1], np.sign(ret[:s - 1])) for s in range(train, len(rows), step)])
    corr = lambda j, pick: round(float(np.corrcoef(X[index[pick], j], gain[pick])[0, 1]), 3)
    out["inputs"] = {name: {"weight_mean": round(float(blocks[:, j].mean()), 4),
                            "weight_same_sign_share": round(float((np.sign(blocks[:, j]) == np.sign(blocks[:, j].mean())).mean()), 2),
                            "corr_first": corr(j, first), "corr_second": corr(j, ~first)}
                     for j, name in enumerate(FEATURES)}
    return out


def gaps(rows: list[dict], people: dict, days: dict) -> np.ndarray:
    dates = sorted(set(people) | set(days))
    after = dict(zip(dates, dates[1:]))
    out = []
    for r in rows:
        day, then = r["date"], after[r["date"]]
        expiry, bar = near(then, days[then])
        old = days[day]["futures"].get(expiry)
        out.append(bar[0] / old[3] - 1 if old and old[3] else np.nan)
    return np.array(out)


def main() -> None:
    people, days = load(Lake.from_env())
    rows, _ = table(people, days)
    print(json.dumps(diagnose(rows, gaps(rows, people, days)), indent=1))


if __name__ == "__main__":
    main()
