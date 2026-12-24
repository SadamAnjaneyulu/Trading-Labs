"""The pass marks a forecast is held to. Arrays are days first, so a mark can be taken over any set of days."""
from __future__ import annotations

import math

import numpy as np

from ..vol_study import newey_west_chance

NEAR = 0.05                     # how far what happened may be from what was said
LEAST_DAYS = 40                 # fewer scored days than this is too few to mark


def level(said: np.ndarray, hit: np.ndarray, breaks: str | None = None) -> dict:
    """A stated frequency against what happened.

    `breaks` is for the 2 standard deviation levels, where 5 points is a lot: the rare thing ("event", or "miss" when
    `hit` is the common one, such as a close staying inside) may also not happen more than twice as often as said."""
    at = np.isfinite(said) & np.isfinite(hit)
    if not at.any():
        return {"count": 0, "passes": None}
    s, h = float(said[at].mean()), float(hit[at].mean())
    ok = abs(h - s) <= NEAR + 1e-12
    if breaks == "event":
        ok = ok and h <= 2 * s + 1e-12
    elif breaks == "miss":
        ok = ok and 1 - h <= 2 * (1 - s) + 1e-12
    days = at.reshape(len(at), -1).any(axis=1).sum()
    return {"count": int(at.sum()), "days": int(days), "said": s, "happened": h,
            "passes": bool(ok) if days >= LEAST_DAYS else None}


def daily(gain: np.ndarray) -> np.ndarray:
    """One number a day from days x anything, leaving out days with none."""
    g = gain.reshape(len(gain), -1)
    have = np.isfinite(g)
    some = have.any(axis=1)
    return np.where(have, g, 0).sum(axis=1)[some] / have.sum(axis=1)[some]


def beats(gain: np.ndarray, luck_under: float, halves: bool = False) -> dict:
    """gain: rival's loss less ours, days first; above zero means ours was closer."""
    g = daily(gain)
    if len(g) < LEAST_DAYS:
        return {"days": int(len(g)), "passes": None}
    half = len(g) // 2
    out = {"days": int(len(g)), "gain": float(g.mean()), "luck": newey_west_chance(g),
           "first_half": float(g[:half].mean()), "second_half": float(g[half:].mean())}
    ok = out["gain"] > 0 and out["luck"] < luck_under
    if halves:
        ok = ok and out["first_half"] > 0 and out["second_half"] > 0
    out["passes"] = bool(ok)
    return out


def all_pass(*marks: dict) -> bool | None:
    """False if any failed, None if none failed but one could not be marked."""
    got = [m["passes"] for m in marks]
    if any(x is False for x in got):
        return False
    return None if any(x is None for x in got) else True


def holm(ps: list[float]) -> list[float]:
    """Holm's correction over these tries."""
    out, worst = [1.0] * len(ps), 0.0
    for rank, i in enumerate(sorted(range(len(ps)), key=lambda i: ps[i])):
        worst = max(worst, min(1.0, ps[i] * (len(ps) - rank)))
        out[i] = worst
    return out


def clean(x):
    """JSON ready: numbers rounded, NaN as null, nothing from numpy."""
    if isinstance(x, dict):
        return {k: clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [clean(v) for v in x]
    if isinstance(x, (bool, np.bool_)):
        return bool(x)
    if isinstance(x, (int, np.integer)):
        return int(x)
    if isinstance(x, (float, np.floating)):
        return round(float(x), 6) if math.isfinite(x) else None
    return x
