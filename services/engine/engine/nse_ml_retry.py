"""Two changes to the ridge line of nse_ml_study, which failed. Approved by the owner and written before the run.

These days have already been scored and taken apart, so a pass here is weaker than the first run's would have been.
It is a candidate for days nobody has seen, not proof.

  window   learn from the last 750 usable sessions only, not from all history
  target   learn the next open-to-close move over the range of the day the call is made, not just up or down
  both     the two together

Everything else is the first study's: the same rows, inputs, penalty, 750 to teach first, 63 a block with one session
left out, cost 0.053% a round trip, days to 13 Nov 2024, and the same pass marks: money after cost, more than always
buying, money after cost in both halves, and under a 5% chance of luck after all 7 tries (the first 4 and these 3).

Run: python -m engine.nse_ml_retry     (prints totals only; this repository and its logs are public)
"""
from __future__ import annotations

import json

import numpy as np

from .lake import Lake
from .ml_study import chance, trades
from .nse_ml_study import COST, FEATURES, LUCK, SHUFFLES, STEP, TRAIN, load, ridge, table

TRIES = 7
WINDOW = 750
VARIANTS = {"window": (WINDOW, False), "target": (None, True), "both": (WINDOW, True)}


def walk(X: np.ndarray, y: np.ndarray, window: int | None, train: int = TRAIN, step: int = STEP) -> np.ndarray:
    """nse_ml_study.walk, keeping only the newest `window` of the earlier rows when one is given."""
    out = np.full(len(y), np.nan)
    for start in range(train, len(y), step):
        end = start - 1
        begin = max(0, end - window) if window else 0
        out[start:start + step] = ridge(X[begin:end], y[begin:end], X[start:start + step])
    return out


def retry(rows: list[dict], train: int = TRAIN, step: int = STEP, shuffles: int = SHUFFLES) -> dict:
    X = np.array([r["x"] for r in rows], dtype=float)
    move, open_ = (np.array([r[k] for r in rows], dtype=float) for k in ("move", "open"))
    ret = move / open_
    test = np.arange(len(rows)) >= train
    n, half = int(test.sum()), int(test.sum()) // 2
    gain, cost = ret[test], COST * open_[test]
    buy = trades(move[test] - cost, open_[test], n)
    spread = np.exp(X[:, FEATURES.index("range today")])          # (high - low) / open of the day of the call
    targets = {False: np.sign(ret), True: ret / spread}
    out = {"forecast": n, "from": rows[train]["date"].isoformat(), "to": rows[-1]["date"].isoformat(),
           "tries": TRIES, "always_buy": buy}
    for name, (window, scaled) in VARIANTS.items():
        call = np.where(walk(X, targets[scaled], window, train, step)[test] >= 0, 1.0, -1.0)
        net = call * move[test] - cost
        found = trades(net, open_[test], n)
        halves = [float((net[:half] / open_[test][:half]).sum()), float((net[half:] / open_[test][half:]).sum())]
        luck = chance(lambda o: float((call[o] * gain).sum()), n, shuffles)
        years = np.array([r["date"].year for r in rows])[test]
        by_year = {int(y): float((net[years == y] / open_[test][years == y]).sum()) for y in sorted(set(years.tolist()))}
        out[name] = found | {"buys": int((call > 0).sum()), "right": float((call == np.sign(gain)).mean()),
                             "halves": halves, "by_year": by_year, "luck": luck,
                             "luck_after_tries": min(1.0, TRIES * luck),
                             "passes": bool(found["return"] > 0 and found["return"] > buy["return"]
                                            and min(halves) > 0 and TRIES * luck < LUCK)}
    return out


def main() -> None:
    people, days = load(Lake.from_env())
    rows, _ = table(people, days)
    print(json.dumps(retry(rows), indent=1))


if __name__ == "__main__":
    main()
