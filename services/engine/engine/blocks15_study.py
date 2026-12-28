"""How often blocks15.py's fixed ranges held, on days already read.

Nothing here is tuned: WINDOW, LEVELS and the models were set before the first run. Markets and days:
NIFTY, BANKNIFTY, SENSEX before 2024-11-18; NQ, ES to 2026-12-23. "nifty_later": 2025-07-10 to 2026-12-22 (already read
by other studies), with everything fitted and counted on days before 2024-11-18 only. 2024-11-18 to 2025-07-09 is
never scored. Prints counts and rates only. Writes nothing to the lake. Run: python -m engine.blocks15_study OUT.json
"""
from __future__ import annotations

import json
import sys
from dataclasses import replace
from datetime import date

import numpy as np
import pyarrow as pa

from . import blocks15 as bk
from . import day_study as ds
from . import next15_markets as m
from .lake import Lake
from .nextday import qlike
from .vol_study import HOURS, _clean

BELL = {0.70: 1.036, 0.80: 1.282, 0.90: 1.645}          # what a random walk with a known size would use
MODELS = ("usual", "line", "sv")


def measure(spec: m.Spec, g: m.Grid, vix_by_day: dict | None, known: np.ndarray, periods: dict) -> dict:
    x = bk.inputs(spec, g, vix_by_day)
    said = {"usual": bk.usual_said(x), "line": bk.line_said(x, known), "sv": bk.sv_said(x, known)}
    held = {name: bk.ranges(x, s, known) for name, s in said.items()}
    same = np.all([np.isfinite(held[name]["stays"][0.9]) & np.isfinite(said[name]) for name in MODELS], axis=0)
    same &= np.isfinite(x["ahead"])
    recent = np.column_stack([x["recent"][:, i] if i is not None else np.full(g.n, np.nan) for i in x["column"]])
    out = {}
    for period, keep in periods.items():
        use = same & keep[:, None]
        if not use.any():
            out[period] = {"blocks": 0}
            continue
        row = {"days": int(use.any(axis=1).sum()), "first": str(g.dates[int(np.flatnonzero(use.any(axis=1))[0])]),
               "last": str(g.dates[int(np.flatnonzero(use.any(axis=1))[-1])])}
        busy = use & (recent >= np.nanquantile(recent[use], 0.8))
        quiet = use & (recent <= np.nanquantile(recent[use], 0.2))
        first = use & (np.arange(use.shape[1]) == 0)[None, :]
        loss = {name: np.where(use, qlike(x["v"], said[name]), np.nan) for name in MODELS}
        for name in MODELS:
            one = {kind: {str(int(100 * level)): bk.score(x, held[name][kind][level], use) for level in bk.LEVELS}
                   for kind in bk.KINDS}
            for label, at in (("busy", busy), ("quiet", quiet), ("first", first)):
                one[label] = {kind: bk.score(x, held[name][kind][0.8], at) for kind in bk.KINDS}
            one["error"] = float(np.mean(loss[name][use]))
            if name != "usual":
                one["over_usual"] = m.compare(loss["usual"], loss[name])
                one["first_over_usual"] = m.compare(loss["usual"][:, :1], loss[name][:, :1])
            row[name] = one
        row["sv_over_line"] = m.compare(loss["line"], loss["sv"])
        row["bell"] = {str(int(100 * level)): bk.score(x, z * np.sqrt(said["line"]), use) for level, z in BELL.items()}
        out[period] = row
    return out


def vix_data(lake: Lake, end: str) -> tuple[dict[date, float], ds.Days]:
    """India VIX at each close, and its 5 minute bars, for sessions before `end`. ds.vix_closes stops at the held
    back date, so days after it need this: without it every later day is given the last VIX before that date."""
    t = lake.read_bars("nse", "INDIAVIX", "1m", m.MARKETS["NIFTY"].first, end, hours=HOURS)
    t = t.filter(pa.array([d < date.fromisoformat(end) for d in t["session_date"].to_pylist()], pa.bool_()))
    closes = {d: float(v) for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist())}   # last bar wins
    return closes, ds.to_days(t)


def run(lake: Lake) -> dict:
    vix = ds.vix_closes(lake)[0]
    out = {}
    for name in ("NIFTY", "BANKNIFTY", "SENSEX", "NQ", "ES"):
        spec = m.MARKETS[name]
        if name in ("NQ", "ES"):
            spec = replace(spec, end=m.EXAM_END)
        g = m.load(lake, spec)
        every = np.ones(g.n, bool)
        out[name] = measure(spec, g, vix if spec.vix else None, every, {"days": every})
        print(f"BLOCKS {name}: {json.dumps(_clean(out[name]))}", flush=True)
    spec = replace(m.MARKETS["NIFTY"], end="2026-12-23")
    g = m.load(lake, spec)
    known = np.array([d < date.fromisoformat(m.MARKETS["NIFTY"].end) for d in g.dates])
    later = np.array([d >= date(2025, 7, 10) for d in g.dates])
    out["nifty_later"] = measure(spec, g, vix_data(lake, spec.end)[0], known, {"days": later})
    print(f"BLOCKS nifty_later: {json.dumps(_clean(out['nifty_later']))}", flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
