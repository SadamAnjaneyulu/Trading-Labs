"""Do stated probabilities mean what they say?

p is what was said (0 to 1) and y what happened (0 or 1), one entry for each forecast.
"""
from __future__ import annotations

import math

import numpy as np

BINS = 10
CLIP = 1e-6                     # keeps the log loss of a forecast of exactly 0 or 1 finite


def reliability(p: np.ndarray, y: np.ndarray, bins: int = BINS) -> list[dict]:
    """For each band of stated probability: how often it was said, what was said on average and what happened."""
    band = np.minimum((p * bins).astype(int), bins - 1)
    return [{"from": b / bins, "to": (b + 1) / bins, "count": int((band == b).sum()),
             "said": float(p[band == b].mean()), "happened": float(y[band == b].mean())}
            for b in np.unique(band)]


def report(p: np.ndarray, y: np.ndarray) -> dict:
    """Brier score and its parts, log loss and expected calibration error.

    The parts are Murphy's, over the bands: reliability (lower is better), resolution (higher is better) and the
    uncertainty of the outcome itself. Inside a band the stated numbers differ a little, so the three add up to the
    Brier score only nearly."""
    p, y = np.asarray(p, float).ravel(), np.asarray(y, float).ravel()
    at = np.isfinite(p) & np.isfinite(y)
    p, y = p[at], y[at]
    if not len(p):
        return {"count": 0}
    table = reliability(p, y)
    share = float(y.mean())
    weight = np.array([r["count"] for r in table]) / len(p)
    said, happened = np.array([r["said"] for r in table]), np.array([r["happened"] for r in table])
    q = np.clip(p, CLIP, 1 - CLIP)
    return {"count": int(len(p)), "said": float(p.mean()), "happened": share,
            "brier": float(np.mean((p - y) ** 2)),
            "reliability": float(weight @ (said - happened) ** 2),
            "resolution": float(weight @ (happened - share) ** 2),
            "uncertainty": share * (1 - share),
            "log_loss": float(-np.mean(y * np.log(q) + (1 - y) * np.log(1 - q))),
            "expected_calibration_error": float(weight @ np.abs(said - happened)),
            "table": table}


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, CLIP, 1 - CLIP)
    return np.log(p / (1 - p))


def fit_rescale(p: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    """The two numbers a, b that make a + b * logit(p) fit what happened best (Platt scaling)."""
    at = np.isfinite(p) & np.isfinite(y)
    X = np.column_stack([np.ones(at.sum()), _logit(p[at])])
    target, beta = y[at].astype(float), np.array([0.0, 1.0])
    for _ in range(50):
        q = 1 / (1 + np.exp(-np.clip(X @ beta, -30, 30)))
        step = np.linalg.solve((X * (q * (1 - q))[:, None]).T @ X + 1e-9 * np.eye(2), X.T @ (target - q))
        beta += step
        if np.abs(step).max() < 1e-9:
            break
    return float(beta[0]), float(beta[1])


def rescale(p: np.ndarray, ab: tuple[float, float]) -> np.ndarray:
    a, b = ab
    z = np.clip(a + b * _logit(p), -30, 30)
    return np.where(np.isfinite(p), 1 / (1 + np.exp(-z)), math.nan)
