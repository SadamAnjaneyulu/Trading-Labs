"""Does futures volume (and, if asked, live India VIX) narrow blocks15.py's fixed ranges?

The rules are in docs/BLOCKS15_VOLUME.md, written before the first run. blocks15.py is not changed: each model here is
its "line" with more columns. All models are fitted and counted on the same days. Days from the held back date on are
never fitted or counted. Prints counts and rates only. Writes nothing to the lake.
Run: python -m engine.blocks15_volume_study OUT.json volume|volume+vix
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
from .desk15_study import closes_on
from .lake import Lake
from .nextday import qlike
from .vol_study import HOURS, _clean, newey_west_chance

INDICES = ("NIFTY", "BANKNIFTY", "SENSEX")
HELD_FROM = date.fromisoformat(m.MARKETS["NIFTY"].end)      # 2024-11-18: nothing from here on is fitted
LATER_FROM, LATER_END = date(2025, 7, 10), "2026-12-23"
LUCK, NARROWER, HIT_SLACK = 0.01, 0.03, 0.01


# ------------------------------------------------------------------ data
def add_volume(out: np.ndarray, t: pa.Table, where: dict[date, int]) -> None:
    """Adds one contract's 1 minute volume to days x 5 minute slots."""
    if not t.num_rows:
        return
    day = np.array([where.get(d, -1) for d in t["session_date"].to_pylist()])
    second = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    slot = (second % 86400 - ds.OPEN_UTC) // 300
    v = np.nan_to_num(np.asarray(t["volume"].to_numpy(zero_copy_only=False), dtype=float))
    keep = (day >= 0) & (slot >= 0) & (slot < out.shape[1])
    np.add.at(out, (day[keep], slot[keep]), v[keep])


def traded_days(volume: np.ndarray) -> np.ndarray:
    """A day with too few slots that traded is a day with no futures volume."""
    out = volume.copy()
    out[(volume > 0).sum(axis=1) < ds.LEAST_BARS] = np.nan
    return out


def futures_volume(lake: Lake, spec: m.Spec, dates: list) -> np.ndarray:
    """Every stored expiry of the index added together, so a monthly roll does not look like a fall."""
    where = {d: i for i, d in enumerate(dates)}
    out = np.zeros((len(dates), spec.slots))
    folder = f"bars/market={spec.market}/"
    prefix = f"{folder}symbol={spec.symbol}_FUT_"                    # a local store lists folders, not part names
    expiries = sorted({key[len(prefix):].split("/")[0] for key, _ in lake.store.list(folder) if key.startswith(prefix)})
    if not expiries:
        raise RuntimeError(f"no {spec.symbol} futures are stored")
    for expiry in expiries:
        add_volume(out, lake.read_bars(spec.market, f"{spec.symbol}_FUT_{expiry}", "1m", spec.first, spec.end,
                                       hours=HOURS), where)
    return traded_days(out)


def vix_data(lake: Lake, end: str) -> tuple[dict[date, float], ds.Days]:
    """India VIX at each close, and its 5 minute bars, for sessions before `end`."""
    t = lake.read_bars("nse", "INDIAVIX", "1m", m.MARKETS["NIFTY"].first, end, hours=HOURS)
    t = t.filter(pa.array([d < date.fromisoformat(end) for d in t["session_date"].to_pylist()], pa.bool_()))
    closes = {d: float(v) for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist())}
    return closes, ds.to_days(t)


# ------------------------------------------------------------------ inputs
def volume_inputs(spec: m.Spec, volume: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(days x times x 2, days x 1): the last 15 minutes and the day so far against usual, and, for the first block,
    yesterday's whole day against usual. "Usual" is the mean of the VOLUME_DAYS days before."""
    def against(x: np.ndarray) -> np.ndarray:
        usual = m.trailing(x[:, None], m.VOLUME_DAYS, np.nanmean)[:, 0]
        return np.log((x + 1) / (usual + 1))

    V = np.stack([np.column_stack([against(volume[:, k - 3:k].sum(axis=1)), against(volume[:, :k].sum(axis=1))])
                  for k in m.times(spec)], axis=1)
    return V, ds.lag(against(volume.sum(axis=1)))[:, None]


def vix_inputs(spec: m.Spec, dates: list, closes: dict[date, float], bars: ds.Days) -> np.ndarray:
    """days x times x 1: India VIX at the last close before the time against yesterday's close."""
    days_with = sorted(closes)
    at = np.searchsorted(np.array([d.toordinal() for d in days_with]), [d.toordinal() for d in dates]) - 1
    before = np.array([closes[days_with[i]] if i >= 0 else np.nan for i in at])
    now = closes_on(bars, dates)
    return np.stack([np.log(now[:, k - 1] / before)[:, None] for k in m.times(spec)], axis=1)


def with_columns(x: dict, extra: np.ndarray, first: np.ndarray | None = None) -> dict:
    """blocks15's inputs with more columns for its line."""
    out = x | {"Z": np.concatenate([x["Z"], extra], axis=2)}
    if first is not None:
        out["first"] = np.concatenate([x["first"], first], axis=1)
    return out


def models(x: dict, V: np.ndarray, Y: np.ndarray, vix: np.ndarray | None) -> tuple[dict, np.ndarray]:
    """{name: inputs} and the days on which every model has all its inputs."""
    out = {"today": x, "volume": with_columns(x, V, Y)}
    have = np.isfinite(V).all(axis=(1, 2)) & np.isfinite(Y).all(axis=1)
    if vix is not None:
        out["live_vix"] = with_columns(x, vix)
        have &= np.isfinite(vix).all(axis=(1, 2))
    return out, have


# ------------------------------------------------------------------ scores
def compare(reference: np.ndarray, mine: np.ndarray) -> dict:
    """reference and mine are losses, days x blocks, NaN where either has none."""
    at = np.isfinite(reference) & np.isfinite(mine)
    days = at.sum(axis=1) >= reference.shape[1] // 2
    if not days.any():
        return {"days": 0}
    at = at & days[:, None]
    gain = np.where(at, reference - mine, 0).sum(axis=1)[days] / at.sum(axis=1)[days]
    half = len(gain) // 2
    return {"days": int(days.sum()), "reference": float(reference[at].mean()), "model": float(mine[at].mean()),
            "gain": float(gain.mean()), "luck": newey_west_chance(gain),
            "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean())}


def scored(x: dict, half: np.ndarray, at: np.ndarray) -> dict:
    """blocks15's score and the mean half width in points over the same blocks."""
    out = bk.score(x, half, at)
    use = at & np.isfinite(half) & np.isfinite(x["ahead"])
    if out["blocks"]:
        out["mean_points"] = float(((np.exp(half[use]) - 1) * x["price"][use]).mean())
    return out


def measure(x: dict, inputs: dict, known: np.ndarray, period: np.ndarray) -> dict:
    """Fits on `known` days, counts the blocks of `period` days where every model and the time of day rule spoke."""
    said = {name: bk.line_said(i, known) for name, i in inputs.items()} | {"time_of_day": bk.usual_said(x)}
    held = {name: bk.ranges(x, s, known) for name, s in said.items()}
    use = period[:, None] & np.isfinite(x["ahead"])
    for name, s in said.items():
        use &= np.isfinite(s) & np.isfinite(held[name]["stays"][bk.LEVELS[-1]])
    if not use.any():
        return {"days": 0}
    recent = np.column_stack([x["recent"][:, i] if i is not None else np.full(len(use), np.nan) for i in x["column"]])
    first = use & (np.arange(use.shape[1]) == 0)[None, :]
    groups = {"first": first, "busy": use & (recent >= np.nanquantile(recent[use], 0.8)),
              "quiet": use & (recent <= np.nanquantile(recent[use], 0.2))}
    loss = {name: np.where(use, qlike(x["v"], s), np.nan) for name, s in said.items()}
    out = {"days": int(use.any(axis=1).sum()), "blocks": int(use.sum())}
    for name in said:
        row = {kind: {str(int(100 * p)): scored(x, held[name][kind][p], use) for p in bk.LEVELS} for kind in bk.KINDS}
        for label, at in groups.items():
            row[label] = {kind: scored(x, held[name][kind][0.8], at) for kind in bk.KINDS}
        row["error"] = float(np.mean(loss[name][use]))
        if name not in ("today", "time_of_day"):
            row["over_today"] = compare(loss["today"], loss[name])
            row["first_over_today"] = compare(loss["today"][:, :1], loss[name][:, :1])
        out[name] = row
    return out


def verdict(results: dict, name: str, arms: int) -> dict:
    """The five pass rules of docs/BLOCKS15_VOLUME.md for one added input."""
    def narrow(r: dict) -> tuple[float, float]:
        mine, today = (r[x]["stays"]["80"] for x in (name, "today"))
        return 1 - mine["mean_points"] / today["mean_points"], mine["stayed_inside"] - today["stayed_inside"]

    nifty, later = results["NIFTY"], results["nifty_later"]
    over = nifty[name]["over_today"]
    narrower, hit = narrow(nifty)
    _, later_hit = narrow(later)
    rules = {
        "1 beyond luck": over["gain"] > 0 and over["luck"] < LUCK / arms,
        "2 both halves": over["first_half"] > 0 and over["second_half"] > 0,
        "3 bank nifty and sensex": all(results[s]["days"] > 0 and results[s][name]["over_today"]["gain"] > 0
                                       for s in ("BANKNIFTY", "SENSEX")),
        "4 narrower": narrower >= NARROWER and abs(hit) <= HIT_SLACK,
        "5 newer days": later[name]["over_today"]["gain"] > 0 and abs(later_hit) <= HIT_SLACK,
    }
    return {"passes": all(rules.values()), "rules": {k: bool(v) for k, v in rules.items()},
            "narrower": narrower, "hit_change": hit, "newer_hit_change": later_hit}


# ------------------------------------------------------------------ one run
def study(spec: m.Spec, g: m.Grid, volume: np.ndarray, vix: dict, vix_bars: ds.Days, live_vix: bool,
          later_from: date | None = None) -> dict:
    x = bk.inputs(spec, g, vix)
    V, Y = volume_inputs(spec, volume)
    inputs, have = models(x, V, Y, vix_inputs(spec, g.dates, vix, vix_bars) if live_vix else None)
    before = np.array([d < HELD_FROM for d in g.dates])
    period = have if later_from is None else have & np.array([d >= later_from for d in g.dates])
    out = measure(x, inputs, have & before, period)
    counted = before if later_from is None else np.array([d >= later_from for d in g.dates])
    out["left_out_days"] = int((counted & g.full & ~have).sum())
    # Today's model on every day, to set beside docs/BLOCKS15.md before anything else is read.
    said = bk.line_said(x, before)
    at = (np.ones(g.n, bool) if later_from is None else counted)[:, None] & np.isfinite(x["ahead"])
    out["documented_check"] = bk.score(x, bk.ranges(x, said, before)["stays"][0.8], at)
    return out


def run(lake: Lake, live_vix: bool) -> dict:
    cut = m.MARKETS["NIFTY"].end
    vix, vix_bars = vix_data(lake, cut)
    out = {}
    for name in INDICES:
        spec = m.MARKETS[name]
        g = m.load(lake, spec)
        out[name] = study(spec, g, futures_volume(lake, spec, g.dates), vix, vix_bars, live_vix)
        print(f"BLOCKSVOL {name}: {json.dumps(_clean(out[name]))}", flush=True)

    spec = replace(m.MARKETS["NIFTY"], end=LATER_END)
    g = m.load(lake, spec)
    volume = futures_volume(lake, spec, g.dates)
    fresh, fresh_bars = vix_data(lake, LATER_END)
    out["nifty_later"] = study(spec, g, volume, fresh, fresh_bars, live_vix, LATER_FROM)
    # blocks15_study.py counted these days with VIX stopped at the held back date. Its figure, for comparison.
    x = bk.inputs(spec, g, vix)
    before = np.array([d < HELD_FROM for d in g.dates])
    later = np.array([d >= LATER_FROM for d in g.dates])[:, None] & np.isfinite(x["ahead"])
    out["nifty_later"]["stale_vix_check"] = bk.score(x, bk.ranges(x, bk.line_said(x, before), before)["stays"][0.8], later)
    print(f"BLOCKSVOL nifty_later: {json.dumps(_clean(out['nifty_later']))}", flush=True)

    names = ["volume"] + (["live_vix"] if live_vix else [])
    out["verdict"] = {name: verdict(out, name, len(names)) for name in names}
    print(f"BLOCKSVOL verdict: {json.dumps(_clean(out['verdict']))}", flush=True)
    return out


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[2] not in ("volume", "volume+vix"):
        raise SystemExit("usage: python -m engine.blocks15_volume_study OUT.json volume|volume+vix")
    result = _clean(run(Lake.from_env(), sys.argv[2] == "volume+vix"))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
