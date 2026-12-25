"""Does the live simulation to the close say things that come true, and does it beat what already passed?

Rules agreed with the user on 25 December 2026, fixed here before any run on real data.

Model     The site's own code: apps/web/src/lib/live/intraday.ts on 5 minute steps, 2,000 paths, seed 7, run by
          apps/web/scripts/mc-check.ts. Its past sessions are the 36 before the day (what ICICI gives at 5 minutes),
          its day size GARCH(1,1) on up to 1,500 daily closes before the day (at least 251), as the panel asks.
Data      Stored 1 minute spot NIFTY, BANKNIFTY (nse) and SENSEX (bse), 09:15 to 15:30, read from 2020-01-01 to
          2024-11-14. Nothing from 2024-11-15 on is read. India VIX for the 09:15 model behind the rival. Scored from
          2021-01-01 on days where every forecast below has a number.
Asked     At 09:20, 10:00, 11:00, 12:00, 13:00 and 14:00 (touch_odds.py's times), from that minute's open:
          1. Touch: does price reach the site's levels (0.5, 1, 1.5 times the expected move, up and down) within 60
             minutes, and by 15:30?
          2. Target before stop: by 15:30, with the target at one of those levels and the stop at another (all 9
             pairs, both ways), is the target reached first? Both in the same minute counts as the stop.
          3. Close bands: does the close land inside the simulation's 5 to 95% and 25 to 75% bands?
Rivals    1. The site's touch odds (touch_odds.py, the share of earlier days that went that far in units of their own
             expected move). It passed on NIFTY; BANKNIFTY and SENSEX get the same method on their own days.
          2. The share of earlier days where the target came first, at the same price distances. Each level is rounded
             up to the next of 600 steps from 0.02% to 8% (about 1% apart) so earlier days can be looked up quickly.
          3. A plain normal band with the same variance still to come and no simulated shape.
Pass      Per index. 1 and 2: lower Brier score than the rival, ahead in both halves of the scored days, and no band
          of stated odds with 100 or more forecasts off by more than 5 points. 3: each band holds within 5 points of
          what it says (the 90% band may also not miss more than twice as often as said). Shown beside it, also a try:
          whether the 90% band's interval score beats the plain band's. Chances of luck (Newey West on daily
          averages) are corrected with Holm's method over all 12 tries (4 per index); a try passes under 5%.
Not done  Other bar sizes, crypto, option prices, costs, and any trade. Every scored day was read by earlier studies,
          so this is a new model on reused days, not on fresh ones.

Run: python -m engine.mc_check prepare DIR, then node apps/web/scripts/mc-check.ts DIR, then
python -m engine.mc_check score DIR OUTPUT.json.
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa

from . import day_study as ds
from . import morning
from . import reel_study as rs
from . import touch_odds
from .forecasting import calibration as cal
from .forecasting.evaluation import beats, clean, level
from .lake import Lake
from .options import OptionsError, fit_garch

START, END = "2020-01-01", "2024-11-15"                     # END is not read
FIRST = date(2021, 1, 1)
FROZEN_BEFORE = date(2024, 11, 18)
INDICES = (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"))
STEP, PAST_SESSIONS, GARCH_CLOSES, LEAST_CLOSES = 5, 36, 1500, 251
GRID = np.geomspace(2e-4, 0.08, 600)
NEVER = 10_000
LUCK, OFF = 0.05, 0.05
SPANS = rs.HORIZONS                                           # {"within 60 minutes": 60, "by 15:30": 375}
CLOSE = "by 15:30"
IST = timezone(timedelta(hours=5, minutes=30))


# ------------------------------------------------------------------ data
def read(lake: Lake, market: str, symbol: str) -> pa.Table:
    return lake.read_bars(market, symbol, "1m", START, END, hours=rs.HOURS)


def daily_closes(t: pa.Table) -> tuple[list[date], np.ndarray]:
    """Each stored session's last close, as ICICI's daily candle would give it."""
    days, closes = t["session_date"].to_pylist(), np.asarray(t["close"].to_numpy(zero_copy_only=False), float)
    last: dict[date, float] = {}
    for d, c in zip(days, closes):
        if c > 0:
            last[d] = float(c)
    out = sorted(last)
    return out, np.array([last[d] for d in out])


def first_hits(m: rs.Days, start: int) -> tuple[np.ndarray, np.ndarray]:
    """For every day, from minute `start`'s open: the running highest log rise and deepest log fall."""
    o = m.o[:, start:start + 1]
    up = np.maximum.accumulate(np.log(m.h[:, start:] / o), axis=1)
    down = np.maximum.accumulate(np.log(o / m.l[:, start:]), axis=1)
    return up, down


def first_index(running: np.ndarray, levels) -> np.ndarray:
    """The first minute (from the start) a running maximum reaches each level, or NEVER."""
    at = np.searchsorted(running, levels, side="left")
    return np.where(at < len(running), at, NEVER)


def target_first(up_at: int, down_at: int, target: int) -> bool:
    """Target reached strictly before the stop. The same minute counts as the stop."""
    hit, stop = (up_at, down_at) if target == 0 else (down_at, up_at)
    return hit < NEVER and hit < stop


def prepare(bars: pa.Table, vix: dict, symbol: str) -> dict:
    """Everything the simulation needs and everything it is scored on, with nothing from after each moment."""
    minutes, d5 = rs.to_days(bars), ds.to_days(bars)
    after = d5.dates[-1] + timedelta(days=1)
    base = morning._prepare(d5, vix, after, float(ds.shape(d5)["close"][-1]), FROZEN_BEFORE)
    walked = dict(zip(d5.dates, (float(x) for x in base["var"][:d5.n])))
    close_days, closes = daily_closes(bars)
    times = {m: j for j, m in enumerate(rs.TOUCH_TIMES)}
    # Earlier days' first touch at every rounded level, from each asking time: the target first rival.
    grid_up = np.full((minutes.n, len(rs.TOUCH_TIMES), len(GRID)), NEVER, np.int32)
    grid_down = grid_up.copy()
    runs = {}
    for m, j in times.items():
        up, down = first_hits(minutes, m)
        runs[m] = (up, down)
        for i in range(minutes.n):
            grid_up[i, j], grid_down[i, j] = first_index(up[i], GRID), first_index(down[i], GRID)

    sessions = []
    for i, day in enumerate(minutes.dates):
        at = datetime(day.year, day.month, day.day, 9, 15, tzinfo=IST).timestamp() * 1000
        sessions.append({"day": day.isoformat(), "bars": [[int(at + 60_000 * STEP * k), float(minutes.o[i, STEP * k]),
                                                          float(minutes.c[i, STEP * k + STEP - 1])]
                                                         for k in range(rs.MINUTES // STEP)]})
    asks, dropped = [], {}
    drop = lambda why: dropped.__setitem__(why, dropped.get(why, 0) + 1)
    for t, day in enumerate(minutes.dates):
        if day < FIRST:
            continue
        if day not in walked or not math.isfinite(walked[day]):
            drop("no 09:15 forecast")
            continue
        before = minutes.take(np.array([x < day for x in minutes.dates], bool))
        known = {x: v for x, v in walked.items() if x < day and math.isfinite(v)}
        try:
            table = touch_odds.table(before, known, walked[day])
        except ValueError:
            drop("too few days for the touch odds")
            continue
        past = np.searchsorted(close_days, day)
        if past < LEAST_CLOSES:
            drop("fewer than 251 daily closes")
            continue
        try:
            garch = fit_garch(closes[max(0, past - GARCH_CLOSES):past], 252)["next_var"]
        except OptionsError:
            drop("GARCH did not fit")
            continue
        earlier = np.arange(t)
        by_time: dict[int, dict] = {}
        for x in table:
            hour, minute = x["at"].split(":")
            m = int(hour) * 60 + int(minute) - 555
            span = SPANS[x["horizon"]]
            stop = min(m + span, rs.MINUTES)
            went = (math.log(minutes.h[t, m:stop].max() / minutes.o[t, m]),
                    math.log(minutes.o[t, m] / minutes.l[t, m:stop].min()))
            ask = by_time.setdefault(m, {"t": t, "m": m, "var": garch, "touch": [], "race": [], "levels": {},
                                         "touch_hit": [], "touch_rival": [], "touch_span": []})
            for side, count in enumerate((x["up"], x["down"])):
                ask["touch"].append([(stop - m) // STEP, x["move"], side])
                ask["touch_hit"].append(float(went[side] >= x["move"]))
                ask["touch_rival"].append(count / x["of"])
                ask["touch_span"].append(x["horizon"])
            if x["horizon"] == CLOSE:
                ask["levels"][x["k"]] = x["move"]
        for m, ask in by_time.items():
            j, (up, down) = times[m], runs[m]
            ask["race_hit"], ask["race_rival"] = [], []
            for a in rs.TOUCH_K:
                for b in rs.TOUCH_K:
                    for target in (0, 1):
                        top, bottom = (ask["levels"][a], ask["levels"][b]) if target == 0 else (ask["levels"][b], ask["levels"][a])
                        ask["race"].append([top, -bottom, target])
                        u, dn = int(first_index(up[t], [top])[0]), int(first_index(down[t], [bottom])[0])
                        ask["race_hit"].append(float(target_first(u, dn, target)))
                        gu = min(int(np.searchsorted(GRID, top)), len(GRID) - 1)
                        gd = min(int(np.searchsorted(GRID, bottom)), len(GRID) - 1)
                        pu, pd = grid_up[earlier, j, gu], grid_down[earlier, j, gd]
                        won = (pu < pd) & (pu < NEVER) if target == 0 else (pd < pu) & (pd < NEVER)
                        ask["race_rival"].append(float(won.mean()))
            ask["moved"] = math.log(minutes.c[t, -1] / minutes.o[t, m])
            del ask["levels"]
            asks.append(ask)
    return {"symbol": symbol, "step": STEP, "past_sessions": PAST_SESSIONS, "sessions": sessions, "asks": asks,
            "dropped": dropped}


# ------------------------------------------------------------------ scoring
def _z(q: float) -> float:
    lo, hi = -10.0, 10.0
    for _ in range(80):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if 0.5 * (1 + math.erf(mid / math.sqrt(2))) < q else (lo, mid)
    return (lo + hi) / 2


def interval_score(low: np.ndarray, high: np.ndarray, x: np.ndarray, alpha: float) -> np.ndarray:
    return (high - low) + (2 / alpha) * (np.maximum(low - x, 0) + np.maximum(x - high, 0))


def by_day(rows: list[dict], key: str, keep=None) -> tuple[np.ndarray, list[int]]:
    """days x entries, one row per scored day, entries in asking order (NaN where a day has fewer)."""
    days = sorted({r["t"] for r in rows})
    at = {t: i for i, t in enumerate(days)}
    got: dict[int, list] = {t: [] for t in days}
    for r in sorted(rows, key=lambda r: (r["t"], r["m"])):
        vals = r[key] if keep is None else [v for v, k in zip(r[key], r[keep[0]]) if k == keep[1]]
        got[r["t"]].extend(vals)
    width = max((len(v) for v in got.values()), default=0)
    out = np.full((len(days), width), np.nan)
    for t, v in got.items():
        out[at[t], :len(v)] = v
    return out, days


def holm(ps: list[float]) -> list[float]:
    out, worst = [1.0] * len(ps), 0.0
    for rank, i in enumerate(sorted(range(len(ps)), key=lambda i: ps[i])):
        worst = max(worst, min(1.0, ps[i] * (len(ps) - rank)))
        out[i] = worst
    return out


def score_index(asks: list[dict], sims: list[dict]) -> dict:
    """The marks for one index. `sims` holds the simulation's answer to each ask, in the same order."""
    rows = []
    for a, s in zip(asks, sims):
        if "skip" in s:
            continue
        rows.append(a | {"touch_mc": s["touch"], "race_mc": s["race"], "bands": s["bands"], "total": s["total"]})
    out: dict = {"asks": len(asks), "scored asks": len(rows), "days": len({r["t"] for r in rows})}
    tries = {}
    for name in SPANS:
        keep = ("touch_span", name)
        mc, _ = by_day(rows, "touch_mc", keep)
        hit, _ = by_day(rows, "touch_hit", keep)
        rival, _ = by_day(rows, "touch_rival", keep)
        tries[f"touch {name}"] = (mc, hit, rival)
    tries["target before stop"] = tuple(by_day(rows, k)[0] for k in ("race_mc", "race_hit", "race_rival"))
    for name, (mc, hit, rival) in tries.items():
        gain = (rival - hit) ** 2 - (mc - hit) ** 2
        rep = cal.report(mc, hit)
        off = max((abs(b["said"] - b["happened"]) for b in rep.get("table", []) if b["count"] >= 100), default=None)
        out[name] = {"against": beats(gain, LUCK, halves=True), "simulation": rep, "rival": cal.report(rival, hit),
                     "worst band off by": off}
    q = np.array([r["bands"] for r in rows]) if rows else np.empty((0, 4))
    x = np.array([r["moved"] for r in rows])
    sd = np.sqrt(np.array([r["total"] for r in rows]))
    t_rows = np.array([r["t"] for r in rows])
    inside90 = ((x >= q[:, 0]) & (x <= q[:, 3])).astype(float) if len(rows) else np.array([])
    inside50 = ((x >= q[:, 1]) & (x <= q[:, 2])).astype(float) if len(rows) else np.array([])
    z90, z50 = _z(0.95), _z(0.75)
    plain90 = (np.abs(x) <= z90 * sd).astype(float)
    plain50 = (np.abs(x) <= z50 * sd).astype(float)
    days = sorted(set(t_rows.tolist()))
    grid = lambda v: by_day([{"t": t, "m": i, "v": [float(y)]} for i, (t, y) in enumerate(zip(t_rows, v))], "v")[0]
    out["close bands"] = {
        "90% band": level(grid(np.full(len(rows), 0.9)), grid(inside90), "miss"),
        "50% band": level(grid(np.full(len(rows), 0.5)), grid(inside50)),
        "plain band, shown": {"90%": float(plain90.mean()) if len(rows) else None,
                              "50%": float(plain50.mean()) if len(rows) else None},
    }
    mc_score = interval_score(q[:, 0], q[:, 3], x, 0.1) if len(rows) else np.array([])
    plain_score = interval_score(-z90 * sd, z90 * sd, x, 0.1)
    out["90% band against the plain band"] = {"against": beats(grid(plain_score - mc_score), LUCK, halves=True)}
    out["scored days"] = len(days)
    return out


def verdict(results: dict) -> dict:
    """Holm over the 12 tries, then each index's verdict."""
    names = [(s, n) for s in results for n in (*[f"touch {x}" for x in SPANS], "target before stop",
                                               "90% band against the plain band")]
    ps = [results[s][n]["against"].get("luck", 1.0) for s, n in names]
    for (s, n), p in zip(names, holm(ps)):
        x = results[s][n]
        x["luck after all 12"] = p
        a = x["against"]
        ok = a["passes"] is not None and a.get("gain", 0) > 0 and p < LUCK and a.get("first_half", 0) > 0 and a.get("second_half", 0) > 0
        if n != "90% band against the plain band":
            off = x["worst band off by"]
            x["passes"] = None if a["passes"] is None or off is None else bool(ok and off <= OFF + 1e-12)
        else:
            x["passes"] = None if a["passes"] is None else bool(ok)
    for s, r in results.items():
        b = r["close bands"]
        r["close bands"]["passes"] = None if None in (b["90% band"]["passes"], b["50% band"]["passes"]) else \
            bool(b["90% band"]["passes"] and b["50% band"]["passes"])
        marks = [r[f"touch {x}"]["passes"] for x in SPANS] + [r["target before stop"]["passes"], b["passes"]]
        r["calibrated and beats the rivals"] = False if False in marks else (None if None in marks else True)
        r["adds over the plain band"] = r["90% band against the plain band"]["passes"]
    return results


def _vix(lake: Lake) -> dict:
    v = lake.read_bars("nse", "INDIAVIX", "1m", START, END, hours=rs.HOURS)
    return {x: float(c) for x, c in zip(v["session_date"].to_pylist(), v["close"].to_pylist()) if c and c > 0}


if __name__ == "__main__":
    step, folder = sys.argv[1], Path(sys.argv[2])
    if step == "prepare":
        folder.mkdir(parents=True, exist_ok=True)
        lake = Lake.from_env()
        vix = _vix(lake)
        for market, symbol in INDICES:
            got = prepare(read(lake, market, symbol), vix, symbol)
            (folder / f"{symbol}.json").write_text(json.dumps(got, allow_nan=False))
            print("PREPARED", symbol, json.dumps({"sessions": len(got["sessions"]), "asks": len(got["asks"]),
                                                  "dropped": got["dropped"]}), flush=True)
    elif step == "score":
        results = {}
        for _, symbol in INDICES:
            asks = json.loads((folder / f"{symbol}.json").read_text())["asks"]
            sims = json.loads((folder / f"{symbol}.sim.json").read_text())
            results[symbol] = score_index(asks, sims)
        result = clean(verdict(results))
        Path(sys.argv[3]).write_text(json.dumps(result, allow_nan=False))
        print("RESULT", json.dumps(result, separators=(",", ":"), allow_nan=False), flush=True)
