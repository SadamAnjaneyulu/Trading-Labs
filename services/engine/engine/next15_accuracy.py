"""next15_markets.py's forecasts counted as "percent right", on days that study has already read.

Same forecasts, settings and inputs. Nothing is fitted differently and nothing decides a pass.

up, directional   A call is "yes" when the model's chance is above one half. Right: the call matched what happened.
                  Naive: the side that had happened more often at that time of day. "Sure" is the tenth of calls
                  furthest from one half. Ties in price are left out of up.
size              The predicted move is the square root of the line's predicted variance. Counted: how often price 15
                  minutes later was within one and within two predicted moves of the price now. Naive: the same with
                  the usual size for that time of day. "Busy" and "quiet" are the fifth of times whose last 15 minutes
                  were largest and smallest against usual.

NQ, ES, BTC are shown before and from 2025-07-01; India only up to 2024-11-14, as before. Prints counts and rates
only. Writes nothing to the lake. Run: python -m engine.next15_accuracy OUTPUT.json
"""
from __future__ import annotations

import json
import sys
from dataclasses import replace
from datetime import date

import numpy as np

from . import day_study as ds
from . import next15_markets as m
from . import next15_study as nx
from .lake import Lake
from .vol_study import _clean


def calls_right(said: np.ndarray, base: np.ndarray, y: np.ndarray, use: np.ndarray) -> dict:
    p, b, seen = said[use], base[use], y[use]
    if not len(p):
        return {"calls": 0}
    lean = np.abs(p - 0.5)
    sure = lean >= np.quantile(lean, 0.9)
    right, naive = (p > 0.5) == seen, (b > 0.5) == seen
    return {"calls": int(len(p)), "happened": float(seen.mean()), "said_yes": float((p > 0.5).mean()),
            "right": float(right.mean()), "naive": float(naive.mean()),
            "sure_right": float(right[sure].mean()), "sure_naive": float(naive[sure].mean())}


def inside(sigma: np.ndarray, move: np.ndarray, price: np.ndarray, recent: np.ndarray, use: np.ndarray) -> dict:
    s, r, now, x = sigma[use], move[use], price[use], recent[use]
    if not len(s):
        return {"calls": 0}
    one = r <= s
    busy, quiet = x >= np.quantile(x, 0.8), x <= np.quantile(x, 0.2)
    return {"calls": int(len(s)), "within_one": float(one.mean()), "within_two": float((r <= 2 * s).mean()),
            "busy_within_one": float(one[busy].mean()), "quiet_within_one": float(one[quiet].mean()),
            "points": float(np.median(s * now))}


def measure(spec: m.Spec, g: m.Grid, partner: m.Grid | None, vix_by_day: dict | None, periods: dict) -> dict:
    """periods: {name: one true or false a day}. Every forecast uses earlier days only, whichever days are counted."""
    t = m.table(spec, g, partner, vix_by_day)
    ks = list(m.times(spec))
    price = m.prices(g)
    now = price[:, ks]
    move = np.abs(np.log(price[:, [k + m.AHEAD for k in ks]] / now))
    out = {name: {} for name in periods}
    for q in ("up", "directional"):
        y, base = t["y"][q], t["base"][q]
        said = {"line": nx.walk(t["X"], y), "trees": m.walk_trees(t["X"], y, True, ds.FIT_CHANCE)[0]}
        both = np.isfinite(said["line"]) & np.isfinite(said["trees"]) & np.isfinite(base) & np.isfinite(y)
        for name, keep in periods.items():
            out[name][q] = {model: calls_right(p, base, y, both & keep[:, None]) for model, p in said.items()}
    v = t["y"]["size"]
    sigma = {"line": np.sqrt(m.per_time(m.walk_log_line(t["Z"], v), v)), "naive": np.sqrt(t["usual"])}
    both = np.isfinite(sigma["line"]) & np.isfinite(sigma["naive"]) & np.isfinite(move) & np.isfinite(t["recent"])
    both &= g.full[:, None]
    for name, keep in periods.items():
        out[name]["size"] = {model: inside(s, move, now, t["recent"], both & keep[:, None]) for model, s in sigma.items()}
    return out


def run(lake: Lake) -> dict:
    specs = {n: replace(s, end=m.EXAM_END) if n in ("NQ", "ES", "BTC") else s for n, s in m.MARKETS.items()}
    grids = {n: m.load(lake, s) for n, s in specs.items()}
    vix = ds.vix_closes(lake)[0]
    out = {}
    for n, spec in specs.items():
        g = grids[n]
        cut = date.fromisoformat(m.MARKETS[n].end)
        early = np.array([d < cut for d in g.dates])
        periods = {"earlier": early} | ({"later": ~early} if spec.end != m.MARKETS[n].end else {})
        out[n] = measure(spec, g, grids.get(spec.partner) if spec.partner else None, vix if spec.vix else None, periods)
        print(f"RIGHT {n}: {json.dumps(_clean(out[n]))}", flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
