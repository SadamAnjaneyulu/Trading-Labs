"""Why the failed Markets views fail, one reasoned fix for each, and the fixes scored on days they never saw.

Written 25 December 2026. Stage "dev" reads only days that earlier studies already read (to 14 Nov 2024) and is where
causes are measured and the one open choice (GARCH or HAR for the size views) is made, by a rule fixed here. Stage
"new" is run once, after the choice is written into CHOSEN and committed, on 10 Jul 2025 to 31 Mar 2026. It reads
18 Nov 2024 to 9 Jul 2025 as inputs only (fits and past averages), and scores and prints nothing about those days.
1 Apr 2026 on is not read: earlier studies keep it sealed.

Causes measured (stage dev, printed under "diagnosis")
  C1 Fat tails: standardized moves z = move / forecast sigma have excess kurtosis, so P(|z| < 1) is above 68.3%
     while P(|z| < 2) is near 95.4% (unit variance Student t with 5 degrees of freedom: 74.7% and 95.1%).
  C2 Stale scale: the tab's 760 day and the live 1,430 day windows still hold 2020, so methods that draw past moves
     as they were (shuffled days, blocks, live paths) are wider than the days that followed.
  C3 Daily closes only: GARCH sees one squared move a day. Intraday 5 minute moves plus the overnight gap (the
     Next session page's measure) carry more information (Andersen, Bollerslev, Diebold, Labys 2003; Corsi 2009).
  C4 Overnight gaps: part of a day's variance arrives as a jump at the open with no path, so the reflection formula
     (one continuous diffusion) overstates how often a level is touched; finish odds are not affected.
  C5 Small samples: a matched share from 30 to 60 days carries sampling error p(1-p)/n, which outweighs a small true
     difference from the all days share (Efron and Morris 1975).

Fixes (one each, no tuning on outcomes)
  F1 Size views 1 and 4: bands from filtered historical simulation (Barone-Adesi et al. 1999): the 68.27% and 95.45%
     quantiles of |z| over the last 500 earlier days (at least 120) times the forecast sigma. The forecast itself is
     GARCH as now, or HAR on the measured variance (nextday.har_forecast) scaled to close to close by the ratio of
     squared close to close moves to measured variance over the last 250 days. Choice rule: HAR if its mean QLIKE
     is below GARCH's on NIFTY and BANKNIFTY pooled dev days, else GARCH. Two variants tried.
  F2 High or calm label: the chosen forecast against the window's flat volatility, as now.
  F3 Path ahead, 5 and 20 sessions: with HAR, a direct HAR regression of the next h days' mean measured variance
     (same scaling); with GARCH, the summed `ahead` variances as now. Bands from past h day standardized moves whose
     outcome was known before the asking day.
  F4 Monte Carlo tab: past days rescaled to today's volatility before drawing (Hull and White 1998): shuffled days
     and blocks of 5 draw x_s * sigma_now / sigma_s with sigma from the same window's GARCH filter; the bell curve
     uses the GARCH variance path ahead instead of the last 250 days' spread; GARCH with past shocks is unchanged.
  F5 Live paths: the same rescaling inside paths.ts's blocks of 5, on the 1,430 day window.
  F6 Option touch odds: one day's (or the span's) variance split into the rest of today's session, the overnight
     gap(s) and the next sessions, with the gap share and the share of a session after 09:20 measured on the 250
     earlier days. A gap is a jump with no path; inside a session a touch uses the Brownian bridge crossing chance
     exp(-2(a-x)(a-y)/v) (Broadie, Glasserman, Kou 1997, without their shift because touches are read on minute highs
     and lows). 4,000 draws, seed 7. Finish odds are unchanged.
  F7 Similar days: the matched share shrunk to the all days share, p = (up + m base) / (n + m), with m by the method
     of moments on earlier asking days' matches of the same horizon (m infinite, so p = base, when the spread is no
     larger than sampling error). The 8 in 10 range is unchanged.

Pass (stage new): the marks of model_check.py. Coverage within 5 points on all scored days and in each half (2 sigma
and 5 to 95: misses no more than twice what is said). Skill: ahead overall and in both halves, luck under 5% after
Holm's correction over every skill try of the stage. Skill tries: views 1, 3, 4 against the 20 day average and
(1, 4) one flat volatility, the label, option touch fix against the current touch odds (one day, by expiry), and
Similar days shrunk against the all days share (3 horizons). The current views are scored on the same days beside.

Run: python -m engine.model_fix STAGE OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date, datetime, time, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from . import analogs
from . import day_study as ds
from . import model_check as mc
from . import reel_study as rs
from .forecasting.calibration import reliability
from .forecasting.evaluation import beats, clean, holm
from .garch import variances
from .lake import Lake
from .nextday import har_forecast
from .options import IST, SECONDS_PER_YEAR, OptionsError, fit_garch, forecast, garch_variances
from .outlook import EXCHANGE_DAYS, block_index

STAGES = {
    "dev": {"read": ("2020-01-01", "2024-11-15"), "score": (date(2021, 7, 1), date(2024, 11, 14))},
    "new": {"read": ("2020-01-01", "2026-04-01"), "score": (date(2025, 7, 10), date(2026, 3, 31))},
}
HELD = (date(2024, 11, 18), date(2025, 7, 9))      # inputs only in stage new, never scored or summarised
CHOSEN = "har"                                     # stage dev, run 51822061541: HAR QLIKE below GARCH on NIFTY and BANKNIFTY
LIVE_DAYS = 1430
PAST_Z, LEAST_Z = 500, 120
SCALE_DAYS = 250
HORIZONS = (5, 20)
LIVE_AHEAD = (1, 5, 10, 20)
MC_PATHS, LIVE_PATHS, TOUCH_DRAWS = 5000, 2000, 4000
LEVELS = mc.LEVELS
Q1, Q2 = mc.ONE, mc.TWO


# ------------------------------------------------------------------ small pieces
def qlike(actual, var):
    return mc.qlike(np.asarray(actual, float), np.asarray(var, float))


def fhs_q(z: list[float], q: float) -> float:
    """The q quantile of |z| over the last PAST_Z standardized moves, NaN with fewer than LEAST_Z."""
    tail = np.abs(np.array(z[-PAST_Z:], float))
    tail = tail[np.isfinite(tail)]
    return float(np.quantile(tail, q)) if len(tail) >= LEAST_Z else math.nan


def har_direct(var: np.ndarray, h: int) -> np.ndarray:
    """Corsi's HAR regressors, target the log of the mean variance over the next h days; refitted each day on
    targets that were complete before it. Index t is the forecast for days t .. t+h-1."""
    n = len(var)
    y = np.full(n, np.nan)
    for t in range(n - h + 1):
        y[t] = math.log(var[t:t + h].mean())
    X = np.full((n + 1, 4), np.nan)
    for t in range(22, n + 1):
        X[t] = [1.0, math.log(var[t - 1]), math.log(var[t - 5:t].mean()), math.log(var[t - 22:t].mean())]
    out = np.full(n + 1, np.nan)
    for t in range(250, n + 1):
        use = np.flatnonzero(np.isfinite(X[:t - h + 1]).all(axis=1) & np.isfinite(y[:t - h + 1]))
        if len(use) < 200:
            continue
        beta = np.linalg.lstsq(X[use], y[use], rcond=None)[0]
        spread = float(np.var(y[use] - X[use] @ beta))
        out[t] = h * math.exp(float(X[t] @ beta) + spread / 2)
    return out


def touch_formula(level: float, sigma: float, drift: float) -> float:
    """read.ts touchChance in log units: from 0 to `level`, total sd `sigma`, total drift `drift`."""
    if level == 0:
        return 1.0
    if not sigma > 0:
        return 0.0
    side = 1 if level > 0 else -1
    a, mu = side * level, side * drift
    from math import erf, exp, sqrt
    phi = lambda z: 0.5 * (1 + erf(z / sqrt(2)))
    return min(1.0, phi((mu - a) / sigma) + exp(2 * mu * a / sigma ** 2) * phi((-a - mu) / sigma))


def touch_jumps(levels: np.ndarray, segments: list[tuple[str, float]], drift: float, rng) -> np.ndarray:
    """Chance of touching each log level (from 0) over `segments` of ("path" or "jump", variance). The drift is
    spread in proportion to variance. A path segment touches by the Brownian bridge crossing chance; a jump only if
    it lands beyond."""
    total = sum(v for _, v in segments)
    x = np.zeros(TOUCH_DRAWS)
    clear = np.ones((TOUCH_DRAWS, len(levels)))
    for kind, v in segments:
        if v <= 0:
            continue
        y = x + drift * v / total + math.sqrt(v) * rng.standard_normal(TOUCH_DRAWS)
        for j, a in enumerate(levels):
            if a > 0:
                lo, hi = x, y
                beyond = hi >= a
                cross = np.exp(-2 * np.maximum(a - lo, 0) * np.maximum(a - hi, 0) / v) if kind == "path" else 0.0
            else:
                beyond = y <= a
                cross = np.exp(-2 * np.maximum(x - a, 0) * np.maximum(y - a, 0) / v) if kind == "path" else 0.0
            clear[:, j] *= np.where(beyond, 0.0, 1 - cross)
        x = y
    return 1 - clear.mean(axis=0)


def past_paths(moves: np.ndarray, days: int, rng) -> np.ndarray:
    """paths.ts pastPaths in numpy: blocks of 5 past moves, drift taken out, summed to each day."""
    x = moves - moves.mean()
    idx = block_index(len(x), LIVE_PATHS, days, 5, rng)
    return np.cumsum(x[idx], axis=1)


def in_band(q: np.ndarray, v: float) -> list[bool]:
    """q = 5, 10, 25, 75, 90, 95 percentiles; inside 5-95, 10-90, 25-75."""
    return [bool(q[0] <= v <= q[5]), bool(q[1] <= v <= q[4]), bool(q[2] <= v <= q[3])]


# ------------------------------------------------------------------ one index, spot views
def spot_rows(d: rs.Days, first: date, last: date) -> dict:
    dates, C = d.dates, d.c[:, -1]
    r = np.diff(np.log(C))                                # r[k-1] is the move into day k
    RV = rs.measured_variance(d)                          # RV[k] is day k's measured variance
    har = har_forecast(RV)
    direct = {h: har_direct(RV, h) for h in HORIZONS}
    rng = np.random.default_rng(7)
    rows, z_g, z_h = [], [], []
    zh = {h: {"garch": [], "har": []} for h in HORIZONS}
    pending = {h: [] for h in HORIZONS}                   # (outcome day, model, z) waiting for their outcome
    live_rows, z_live = [], []
    near = near_live = None
    diag = {"window_ratio": [], "live_ratio": []}
    for t in range(1, len(dates) - 1):
        a = mc.window(dates, t, EXCHANGE_DAYS)
        if t - a < 251:
            continue
        c = C[a:t]
        try:
            fit = fit_garch(c, 252, near)
        except OptionsError:
            continue
        near = (fit["omega"] * 1e4, fit["alpha"], fit["beta"])
        xr = np.diff(np.log(c))
        x = xr - fit["mu"]
        h = variances(x, fit, float(x.var()))
        ahead = garch_variances(fit, max(HORIZONS))
        past = np.arange(max(1, t - SCALE_DAYS), t)
        scale = float(np.sum(r[past - 1] ** 2) / np.sum(RV[past]))
        v_g, v_h = float(h[-1]), float(har[t] * scale) if np.isfinite(har[t]) else math.nan
        move = float(r[t - 1])
        # standardized moves whose outcome is now known (days before t)
        for k in HORIZONS:
            keep = []
            for (day, model, sd, out) in pending[k]:
                (zh[k][model].append(out / sd) if day < t else keep.append((day, model, sd, out)))
            pending[k] = keep
        row = {"t": t, "date": dates[t], "move": move, "garch": v_g, "har": v_h, "flat": float(x.var()),
               "month": float(np.mean(r[t - 21:t - 1] ** 2)),
               "q_g": (fhs_q(z_g, Q1), fhs_q(z_g, Q2)), "q_h": (fhs_q(z_h, Q1), fhs_q(z_h, Q2)), "ahead": {}, "mc": {}}
        if first <= dates[t] <= last:
            diag["window_ratio"].append(float(xr.std() / np.std(r[t - 1:t + 19])) if t + 19 <= len(r) else math.nan)
        z_g.append(move / math.sqrt(v_g))
        if np.isfinite(v_h):
            z_h.append(move / math.sqrt(v_h))
        for k in HORIZONS:
            if t - 1 + k > len(r):
                continue
            out = float(r[t - 1:t - 1 + k].sum())
            vg, vh = float(ahead[:k].sum()), float(direct[k][t] * scale) if np.isfinite(direct[k][t]) else math.nan
            row["ahead"][k] = {"out": out, "garch": vg, "har": vh, "month": k * row["month"],
                               "q_g": fhs_q(zh[k]["garch"], Q1), "q_h": fhs_q(zh[k]["har"], Q1)}
            pending[k].append((t + k - 1, "garch", math.sqrt(vg), out))
            if np.isfinite(vh):
                pending[k].append((t + k - 1, "har", math.sqrt(vh), out))
        if first <= dates[t] <= last:
            sig = np.sqrt(h[:-1])
            rescaled = x * math.sqrt(h[-1]) / sig
            path_var = np.cumsum(ahead)
            for k in HORIZONS:
                if t - 1 + k > len(r):
                    continue
                out = row["ahead"][k]["out"]
                normal = math.sqrt(path_var[k - 1]) * rng.standard_normal(MC_PATHS)
                boot = rescaled[rng.integers(0, len(x), size=(MC_PATHS, k))].sum(axis=1)
                block = rescaled[block_index(len(x), MC_PATHS, k, 5, rng)].sum(axis=1)
                row["mc"][k] = {name: in_band(np.percentile(v, [5, 10, 25, 75, 90, 95]), out)
                                for name, v in (("normal", normal), ("bootstrap", boot), ("block", block))}
                # the tab's current methods on the same day, for before and after
                xs = xr - xr.mean()
                cur = {"normal": xs[-250:].std(ddof=1) * math.sqrt(k) * rng.standard_normal(MC_PATHS),
                       "bootstrap": xs[rng.integers(0, len(xs), size=(MC_PATHS, k))].sum(axis=1),
                       "block": xs[block_index(len(xs), MC_PATHS, k, 5, rng)].sum(axis=1)}
                row["mc_current"] = row.get("mc_current", {})
                row["mc_current"][k] = {name: in_band(np.percentile(v, [5, 10, 25, 75, 90, 95]), out) for name, v in cur.items()}
            # Live, asked at the close of day t: closes through t-1, the price now is close t.
            b = mc.window(dates, t, LIVE_DAYS)
            cl = C[b:t]
            try:
                lf = fit_garch(cl, 252, near_live)
            except OptionsError:
                lf = None
            if lf and t + 1 < len(C):
                near_live = (lf["omega"] * 1e4, lf["alpha"], lf["beta"])
                lx = np.diff(np.log(cl))
                today = float(r[t - 1])
                tomorrow_g = lf["omega"] + lf["alpha"] * (today - lf["mu"]) ** 2 + lf["beta"] * lf["next_var"]
                lh = variances(lx - lf["mu"], lf, float((lx - lf["mu"]).var()))
                after = (lx - lf["mu"]) * math.sqrt(tomorrow_g) / np.sqrt(lh[:-1]) + lf["mu"]
                before_p = past_paths(lx, max(LIVE_AHEAD), rng)
                after_p = past_paths(after, max(LIVE_AHEAD), rng)
                ends = {k: float(math.log(C[t + k] / C[t])) for k in LIVE_AHEAD if t + k < len(C)}
                live_rows.append({"t": t, "date": dates[t], "tomorrow": float(r[t]), "garch": float(tomorrow_g),
                                  "q_g": (fhs_q(z_live, Q1), fhs_q(z_live, Q2)),
                                  "month": float(np.mean(r[t - 20:t] ** 2)), "flat": float(lx.var()),
                                  "paths": {k: (in_band(np.percentile(before_p[:, k - 1], [5, 10, 25, 75, 90, 95]), e),
                                                in_band(np.percentile(after_p[:, k - 1], [5, 10, 25, 75, 90, 95]), e))
                                            for k, e in ends.items()},
                                  "live_ratio": float(lx.std() / np.std(r[t:t + 20])) if t + 20 <= len(r) else math.nan})
                z_live.append(float(r[t]) / math.sqrt(tomorrow_g))     # known at the next close, before the next ask
        rows.append(row)
    # HAR for tomorrow at the close of day t is the same series one day on: info through day t.
    by = {x["t"]: x for x in rows}
    for lr in live_rows:
        nxt = by.get(lr["t"] + 1)
        lr["har"] = nxt["har"] if nxt else math.nan
        lr["q_h"] = nxt["q_h"] if nxt else (math.nan, math.nan)
    scored = [x for x in rows if first <= x["date"] <= last]
    return {"rows": scored, "live": live_rows, "diag": diag, "z_garch": z_g, "z_har": z_h}


def kurtosis(z) -> float:
    z = np.asarray(z, float)
    return float(np.mean(z ** 4) / np.mean(z ** 2) ** 2 - 3)


def cover(said: float, hit, breaks=None) -> dict:
    hit = np.asarray(hit, float)
    return mc.halves_ok(np.full(len(hit), said), hit, breaks)


def score_spot(s: dict, chosen: str | None) -> dict:
    rows, live = s["rows"], s["live"]
    move = np.array([x["move"] for x in rows])
    out = {"days": len(rows)}
    zg = np.array(s["z_garch"])
    out["diagnosis, spot"] = {
        "garch z, excess kurtosis": kurtosis(zg), "garch z inside 1": float(np.mean(np.abs(zg) <= 1)),
        "garch z inside 2": float(np.mean(np.abs(zg) <= 2)),
        "tab window sd over next 20 days' sd, median": float(np.nanmedian(s["diag"]["window_ratio"])),
        "live window sd over next 20 days' sd, median": float(np.nanmedian([x["live_ratio"] for x in live])),
        "qlike garch": float(np.mean(qlike(move ** 2, [x["garch"] for x in rows]))),
        "qlike har": float(np.nanmean(qlike(move ** 2, [x["har"] for x in rows]))),
        "qlike last 20 days": float(np.mean(qlike(move ** 2, [x["month"] for x in rows]))),
    }
    models = [chosen] if chosen else ["garch", "har"]
    for m in models:
        qk = "q_g" if m == "garch" else "q_h"
        ok = [x for x in rows if np.isfinite(x[m]) and np.isfinite(x[qk][0])]
        mv, v = np.array([x["move"] for x in ok]), np.array([x[m] for x in ok])
        q1, q2 = np.array([x[qk][0] for x in ok]), np.array([x[qk][1] for x in ok])
        out[f"1 next session, fixed ({m})"] = {
            "inside the 2 in 3 band": cover(Q1, np.abs(mv) <= q1 * np.sqrt(v)),
            "inside the 19 in 20 band": cover(Q2, np.abs(mv) <= q2 * np.sqrt(v), "miss"),
            "skill against last 20 days": beats(qlike(mv ** 2, [x["month"] for x in ok]) - qlike(mv ** 2, v), 1.0, halves=True),
            "skill against flat": beats(qlike(mv ** 2, [x["flat"] for x in ok]) - qlike(mv ** 2, v), 1.0, halves=True)}
        high = v > np.array([x["flat"] for x in ok])
        out[f"2 high or calm, fixed ({m})"] = {"bigger on high days": mc.label_beats(high, mv)}
        three = {}
        for k in HORIZONS:
            got = [x["ahead"][k] for x in ok if k in x["ahead"] and np.isfinite(x["ahead"][k][m]) and np.isfinite(x["ahead"][k][qk])]
            o, vv = np.array([g["out"] for g in got]), np.array([g[m] for g in got])
            three[f"{k} sessions"] = {"inside the 2 in 3 band": cover(Q1, np.abs(o) <= np.array([g[qk] for g in got]) * np.sqrt(vv)),
                                      "skill against last 20 days": beats(qlike(o ** 2, [g["month"] for g in got]) - qlike(o ** 2, vv), 1.0, halves=True)}
        out[f"3 path ahead, fixed ({m})"] = three
        lok = live
        lm = np.array([x["tomorrow"] for x in lok])
        lv = np.array([x[m] for x in lok], float)
        lq = np.array([x["q_h" if m == "har" else "q_g"] for x in lok], float).reshape(-1, 2)
        keep = np.isfinite(lv) & np.isfinite(lq[:, 0])
        if keep.sum():
            lm, lv, lq = lm[keep], lv[keep], lq[keep]
            lk = [x for x, k in zip(lok, keep) if k]
            out[f"4 live tomorrow, fixed ({m})"] = {
                "inside the 2 in 3 band": cover(Q1, np.abs(lm) <= lq[:, 0] * np.sqrt(lv)),
                "inside the 19 in 20 band": cover(Q2, np.abs(lm) <= lq[:, 1] * np.sqrt(lv), "miss"),
                "skill against last 20 days": beats(qlike(lm ** 2, [x["month"] for x in lk]) - qlike(lm ** 2, lv), 1.0, halves=True),
                "skill against flat": beats(qlike(lm ** 2, [x["flat"] for x in lk]) - qlike(lm ** 2, lv), 1.0, halves=True)}
    # the current views on the same days (shown, not counted as tries)
    vg = np.array([x["garch"] for x in rows]); sd = np.sqrt(vg)
    out["1 next session, current"] = {"inside 1 sigma": cover(Q1, np.abs(move) <= sd),
                                      "inside 2 sigma": cover(Q2, np.abs(move) <= 2 * sd, "miss"),
                                      "skill against last 20 days": beats(qlike(move ** 2, [x["month"] for x in rows]) - qlike(move ** 2, vg), 1.0, halves=True),
                                      "skill against flat": beats(qlike(move ** 2, [x["flat"] for x in rows]) - qlike(move ** 2, vg), 1.0, halves=True)}
    out["2 high or calm, current"] = {"bigger on high days": mc.label_beats(vg > np.array([x["flat"] for x in rows]), move)}
    three = {}
    for k in HORIZONS:
        got = [x["ahead"][k] for x in rows if k in x["ahead"]]
        o, vv = np.array([g["out"] for g in got]), np.array([g["garch"] for g in got])
        three[f"{k} sessions"] = {"inside 1 sigma": cover(Q1, np.abs(o) <= np.sqrt(vv)),
                                  "skill against last 20 days": beats(qlike(o ** 2, [g["month"] for g in got]) - qlike(o ** 2, vv), 1.0, halves=True)}
    out["3 path ahead, current"] = three
    lm, lv = np.array([x["tomorrow"] for x in live]), np.array([x["garch"] for x in live])
    out["4 live tomorrow, current"] = {"inside 1 sigma": cover(Q1, np.abs(lm) <= np.sqrt(lv)),
                                       "inside 2 sigma": cover(Q2, np.abs(lm) <= 2 * np.sqrt(lv), "miss"),
                                       "skill against last 20 days": beats(qlike(lm ** 2, [x["month"] for x in live]) - qlike(lm ** 2, lv), 1.0, halves=True),
                                       "skill against flat": beats(qlike(lm ** 2, [x["flat"] for x in live]) - qlike(lm ** 2, lv), 1.0, halves=True)}
    cur5 = {}
    for k in HORIZONS:
        for name in ("normal", "bootstrap", "block"):
            got = np.array([x["mc_current"][k][name] for x in rows if k in x.get("mc_current", {})], float)
            if len(got):
                cur5[f"{name}, {k} sessions"] = {"5 to 95": cover(0.9, got[:, 0], "miss"), "10 to 90": cover(0.8, got[:, 1]),
                                                 "25 to 75": cover(0.5, got[:, 2])}
    out["5 monte carlo tab, current"] = cur5
    five = {}
    for k in HORIZONS:
        for name in ("normal", "bootstrap", "block"):
            got = np.array([x["mc"][k][name] for x in rows if k in x.get("mc", {})], float)
            if len(got):
                five[f"{name}, {k} sessions"] = {"5 to 95": cover(0.9, got[:, 0], "miss"), "10 to 90": cover(0.8, got[:, 1]),
                                                 "25 to 75": cover(0.5, got[:, 2])}
    out["5 monte carlo tab, fixed"] = five
    six_b, six_a = {}, {}
    for k in LIVE_AHEAD:
        got = [x["paths"][k] for x in live if k in x["paths"]]
        bb, aa = np.array([g[0] for g in got], float), np.array([g[1] for g in got], float)
        six_b[f"{k} sessions"] = {"5 to 95": cover(0.9, bb[:, 0], "miss"), "25 to 75": cover(0.5, bb[:, 2])}
        six_a[f"{k} sessions"] = {"5 to 95": cover(0.9, aa[:, 0], "miss"), "25 to 75": cover(0.5, aa[:, 2])}
    out["6 live paths, current"], out["6 live paths, fixed"] = six_b, six_a
    return out


# ------------------------------------------------------------------ options (NIFTY)
def shares(d: rs.Days, i: int) -> tuple[float, float]:
    """Overnight share of variance and the share of a session after 09:20, over the 250 days before row i."""
    lo = max(1, i - SCALE_DAYS)
    night = np.log(d.o[lo:i, 0] / d.c[lo - 1:i - 1, -1]) ** 2
    five = np.log(np.column_stack([d.o[lo:i, 0], d.c[lo:i, 4::5]]))
    steps = np.diff(five, axis=1) ** 2
    day = steps.sum(axis=1)
    g = float(night.sum() / (night.sum() + day.sum()))
    rest = float(steps[:, 1:].sum() / day.sum())          # the first step is 09:15 to 09:19
    return g, rest


def option_rows(lake: Lake, d: rs.Days, dates: list, C: np.ndarray, first: date, last: date) -> list[dict]:
    at = {x: i for i, x in enumerate(d.dates)}
    under = "options/market=nse/underlying=NIFTY/"
    expiries = sorted(date.fromisoformat(k[len(mc.OPTION_PREFIX):].split("/")[0])
                      for k, _ in lake.store.list(under) if k.startswith(mc.OPTION_PREFIX))
    expiries = [e for e in expiries if e <= last]
    close_at = {x: i for i, x in enumerate(dates)}
    loaded: dict = {}
    rng = np.random.default_rng(7)
    out = []
    for i, today in enumerate(d.dates):
        if not first <= today <= last or i + 1 >= d.n:
            continue
        expiry = next((e for e in expiries if e > today), None)
        if expiry is None or expiry not in at or (expiry - today).days > 10:
            continue
        if expiry not in loaded:
            loaded.clear()
            t = pq.read_table(io.BytesIO(lake.store.get(f"{mc.OPTION_PREFIX}{expiry.isoformat()}/data.parquet")),
                              columns=["ts", "strike", "right", "close"])
            od, om = mc.minute_of_day(t["ts"])
            loaded[expiry] = (od, om, np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                              np.array([x == "C" for x in t["right"].to_pylist()], dtype=bool),
                              np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float))
        now = datetime.combine(today, time(9, 20), IST)
        end = datetime.combine(expiry, time(15, 30), IST)
        T = (end - now).total_seconds() / SECONDS_PER_YEAR
        got = mc.atm_at(loaded[expiry], (today - date(1970, 1, 1)).days, 9 * 60 + 20, T)
        j = close_at.get(today)
        if not got or j is None or j - mc.window(dates, j, LIVE_DAYS) < 251:
            continue
        iv, F = got
        try:
            fc = forecast(C[mc.window(dates, j, LIVE_DAYS):j], 252, now.isoformat(), end.isoformat(), F, mc.RATE, [F], paths=2000)
        except OptionsError:
            continue
        spot = F * math.exp(-mc.RATE * T)
        days_left, e = fc["days_left"], at[expiry]
        sd_day = iv * math.sqrt(T / max(days_left, 1))
        sd_exp = iv * math.sqrt(T)
        g, rest = shares(d, i)
        nights = e - i
        v = sd_exp ** 2 / ((1 - g) * rest + nights)
        day_segments = [("path", (1 - g) * rest * sd_day ** 2), ("jump", g * sd_day ** 2), ("path", (1 - g) * (1 - rest) * sd_day ** 2)]
        exp_segments = [("path", (1 - g) * rest * v)] + [s for _ in range(nights) for s in (("jump", g * v), ("path", (1 - g) * v))]
        row = {"date": today}
        for span, sd, segs, drift, hi, lo in (
                ("day", sd_day, day_segments, -sd_day ** 2 / 2,
                 max(np.nanmax(d.h[i, mc.ASK:]), np.nanmax(d.h[i + 1, :mc.ASK])), min(np.nanmin(d.l[i, mc.ASK:]), np.nanmin(d.l[i + 1, :mc.ASK]))),
                ("expiry", sd_exp, exp_segments, math.log(F / spot) - sd_exp ** 2 / 2,
                 max(np.nanmax(d.h[i, mc.ASK:]), *(np.nanmax(d.h[k]) for k in range(i + 1, e + 1))),
                 min(np.nanmin(d.l[i, mc.ASK:]), *(np.nanmin(d.l[k]) for k in range(i + 1, e + 1))))):
            levels = np.array([round(spot * math.exp(k * sd) / mc.STEP) * mc.STEP for k in LEVELS])
            logs = np.log(levels / spot)
            row[span] = {"before": [touch_formula(a, sd, drift) for a in logs],
                         "after": touch_jumps(logs, segs, drift, rng).tolist(),
                         "hit": [float(hi >= L) if L > spot else float(lo <= L) for L in levels]}
        row["shares"] = (g, rest)
        out.append(row)
    return out


def score_options(rows: list[dict]) -> dict:
    out = {"days": len(rows), "diagnosis, options": {
        "overnight share, median": float(np.median([r["shares"][0] for r in rows])) if rows else None,
        "share of a session after 09:20, median": float(np.median([r["shares"][1] for r in rows])) if rows else None}}
    for span, name in (("day", "one day"), ("expiry", "by expiry")):
        b = np.array([r[span]["before"] for r in rows]); a = np.array([r[span]["after"] for r in rows])
        y = np.array([r[span]["hit"] for r in rows])
        marks = {}
        for tag, p in (("current", b), ("fixed", a)):
            table = reliability(p.ravel(), y.ravel())
            off = max((abs(t["said"] - t["happened"]) for t in table if t["count"] >= 100), default=None)
            marks[tag] = {"table": table, "worst band off by": off, "passes": None if off is None else bool(off <= 0.05 + 1e-12),
                          "brier": float(np.mean((p - y) ** 2))}
        marks["skill, fixed against current"] = beats((b - y) ** 2 - (a - y) ** 2, 1.0, halves=True)
        out[f"7 touch odds, {name}"] = marks
    return out


# ------------------------------------------------------------------ Similar days (NIFTY)
def similar_rows(bars: pa.Table, first: date, last: date) -> dict:
    """Every asking day from 2021 to `last` (earlier ones feed the shrink weight); `first` is kept for the caller."""
    t = analogs.Table(ds.to_days(bars), analogs.previous_closes(bars), *HELD)
    out = {"next15": [], "hour": [], "close": []}
    for i in range(1, t.n):
        if not date(2021, 1, 1) <= t.dates[i] <= last:
            continue
        past = mc.head(t, i)
        opened, prev = float(t.price[i, 0]), float(t.prev[i])
        for mark in range(analogs.MARKS):
            now = float(t.price[i, mark])
            if not (np.isfinite(now) and now > 0):
                continue
            r = analogs.study(past, mark, "pct", "since_open", opened - prev, now - opened if mark else 0.0, prev)
            for h in r["horizons"]:
                end = {"next15": mark + 1, "hour": mark + 4, "close": analogs.MARKS}[h["key"]]
                later = float(t.price[i, end])
                if np.isfinite(later) and h["n"] >= analogs.FEW:
                    out[h["key"]].append({"day": i, "date": t.dates[i], "n": h["n"], "upn": h["up"], "base": h["base_up"],
                                          "up": float((later / now - 1) > 0)})
    return out


def shrink_weights(rows: list[dict]) -> list[float]:
    """For each ask, the method of moments weight m from every ask on an earlier day: the spread of matched shares
    around the all days share beyond sampling error. Infinite (no weight on the match) below 200 earlier asks or when
    the spread is no larger than sampling error."""
    order = sorted(range(len(rows)), key=lambda k: rows[k]["day"])
    out = [math.inf] * len(rows)
    s_tau = s_bb = 0.0
    count = 0
    pending: list[int] = []
    day = None
    for k in order:
        r = rows[k]
        if r["day"] != day:
            for q in pending:
                p = rows[q]
                ph, b, n = p["upn"] / p["n"], p["base"], p["n"]
                s_tau += (ph - b) ** 2 - b * (1 - b) / n
                s_bb += b * (1 - b)
                count += 1
            pending, day = [], r["day"]
        if count >= 200 and s_tau > 0:
            out[k] = (s_bb / count) / (s_tau / count) - 1
        pending.append(k)
    return out


def score_similar(sim: dict, first: date, last: date) -> dict:
    out = {}
    for key, every in sim.items():
        ms = shrink_weights(every)
        for r, m in zip(every, ms):
            r["p"] = r["base"] if math.isinf(m) else (r["upn"] + m * r["base"]) / (r["n"] + m)
            r["raw"], r["m"] = r["upn"] / r["n"], m
        rows = [r for r in every if first <= r["date"] <= last]
        gain = lambda r: (r["base"] - r["up"]) ** 2 - (r["p"] - r["up"]) ** 2
        raw = lambda r: (r["base"] - r["up"]) ** 2 - (r["raw"] - r["up"]) ** 2
        ph = np.array([r["raw"] for r in rows]); b = np.array([r["base"] for r in rows]); n = np.array([r["n"] for r in rows])
        out[key] = {"asks": len(rows),
                    "diagnosis": {"mean gap of matched share from all days share": float(np.mean(np.abs(ph - b))) if len(rows) else None,
                                  "sampling error alone would give": float(np.mean(np.sqrt(b * (1 - b) / n) * math.sqrt(2 / math.pi))) if len(rows) else None,
                                  "share of asks with no weight on the match": float(np.mean([math.isinf(r["m"]) for r in rows])) if rows else None,
                                  "median weight m": float(np.median([r["m"] for r in rows if not math.isinf(r["m"])])) if any(not math.isinf(r["m"]) for r in rows) else None},
                    "skill, current against all days": beats(mc.by_day(rows, raw), 1.0, halves=True) if rows else {"passes": None},
                    "skill, fixed against all days": beats(mc.by_day(rows, gain), 1.0, halves=True) if rows else {"passes": None}}
    return {"8 similar days": out}


# ------------------------------------------------------------------ run
def tries(results: dict, stage_tries: list[str]) -> int:
    """Holm over the skill marks this stage counts; the current views' skill marks are shown, not counted."""
    found = []

    def walk(node, current):
        if isinstance(node, dict):
            for k, v in node.items():
                here = current or "current" in str(k)
                if isinstance(v, dict) and "luck" in v and any(k.startswith(s) for s in stage_tries) and not here:
                    found.append(v)
                elif isinstance(v, dict):
                    walk(v, here)
    walk(results, False)
    for m, p in zip(found, holm([m["luck"] for m in found])):
        m["luck after holm"] = p
        m["passes"] = bool(m["gain"] > 0 and m["first_half"] > 0 and m["second_half"] > 0 and p < mc.LUCK)
    return len(found)


def run(stage: str, output: str) -> None:
    cfg = STAGES[stage]
    first, last = cfg["score"]
    if stage == "new" and CHOSEN is None:
        raise SystemExit("Write the dev choice into CHOSEN and commit it before the new stage.")
    lake = Lake.from_env()
    results = {}
    for market, symbol in mc.INDICES:
        bars = lake.read_bars(market, symbol, "1m", *cfg["read"], hours=rs.HOURS)
        d = rs.to_days(bars)
        assert d.dates[-1] < date.fromisoformat(cfg["read"][1])
        print("READ", symbol, d.n, "full sessions", d.dates[0], d.dates[-1], flush=True)
        s = spot_rows(d, first, last)
        r = score_spot(s, CHOSEN)
        if symbol == "NIFTY":
            r |= score_options(option_rows(lake, d, d.dates, d.c[:, -1], first, last))
            r |= score_similar(similar_rows(bars, first, last), first, last)
        results[symbol] = r
        print("DONE", symbol, r["days"], "scored days", flush=True)
    n = tries(results, ["skill against", "bigger on", "skill, fixed"])
    if stage == "dev":
        g = sum(results[s]["diagnosis, spot"]["qlike garch"] for s in ("NIFTY", "BANKNIFTY"))
        h = sum(results[s]["diagnosis, spot"]["qlike har"] for s in ("NIFTY", "BANKNIFTY"))
        choice = "har" if h < g else "garch"
    else:
        choice = CHOSEN
    final = clean({"stage": stage, "scored": [first.isoformat(), last.isoformat()], "skill tries": n,
                   "choice": choice, "results": results})
    open(output, "w").write(json.dumps(final, indent=1))
    print(json.dumps(final, indent=1)[:400000])


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2])
