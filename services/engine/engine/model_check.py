"""Do the untested model views on Markets say things that come true on past days?

Rules fixed here on 25 December 2026, committed before any run on real data. The views are not changed by this
check; it only reads stored bars and prints counts and rates.

Data      Stored 1 minute spot NIFTY, BANKNIFTY (nse) and SENSEX (bse), 09:15 to 15:30, read from 2020-01-01 to
          2024-11-14. Nifty option bars (last trades, no bid and ask) for expiries up to 2024-11-14. Nothing from
          2024-11-15 on is read, so the held back window from 18 Nov 2024 stays unread. Asking days are scored from
          2021-01-01 (options: every day with an option file). Every scored day was read by earlier studies, so
          these are untuned models on reused days, not fresh ones. Daily closes are each session's last minute close.
Code      The app's own functions: engine.options.fit_garch and garch_variances, engine.garch.variances (GARCH tab),
          engine.outlook.simulate_returns (Monte Carlo tab), engine.options.forecast (GARCH to expiry), engine.skew
          and engine.options (at the money IV and forward from last trades), engine.analogs (Similar days), and in
          TypeScript apps/web/src/lib/live/paths.ts and read.ts (live readings), run by apps/web/scripts/model-check.ts.

Views and tries (index means NIFTY, BANKNIFTY and SENSEX each; option views are NIFTY only)
  1 GARCH tab, next session usual move. Asked before the open with the tab's window (closes of the 760 calendar days
    before). Claim: the move stays inside 1 sigma on about 2 days in 3 and inside the 2 sigma band on 19 in 20.
    Calibration: 1 sigma and 2 sigma coverage. Skill: lower QLIKE (squared close to close move) than (a) the
    average squared move of the last 20 sessions and (b) one constant volatility over the same window (the tab's
    "flat"). 2 tries per index.
  2 GARCH tab, high or calm label (next above flat). Claim: high days move more. Mean squared move on high days
    above calm days, by a daily gain series (+1 x squared move on high days scaled, see `label_gain`). 1 try per index.
  3 GARCH tab, path ahead and after a shock: the usual move over the next 5 and 20 sessions (square root of the
    summed `ahead` variances). Calibration: 1 sigma coverage of the 5 and 20 session move. Skill: lower QLIKE than
    the last 20 sessions' average squared move times the horizon. 2 tries per index.
  4 GARCH live reading, tomorrow's usual move if today ends at the price now (paths.ts usualAhead), asked at the
    close: fit on completed closes of the 1,430 calendar days before (ICICI's daily window), today's move given.
    Calibration and skill as in view 1. 2 tries per index.
  5 Monte Carlo tab, four methods (bell curve, shuffled days, blocks of 5, GARCH with past shocks), 10,000 paths,
    horizons 5 (the default) and 20 sessions, tab window. Calibration only: the 8 in 10 band (10 to 90), the 5 to 95
    and the 25 to 75 bands hold within 5 points. No luck try.
  6 Monte Carlo live paths over 1 to 20 sessions (paths.ts pastPaths, 2,000 paths, seed 7), asked at the close on
    the 1,430 day window. Calibration only: the 9 in 10 band (5 to 95) and the middle half (25 to 75) after 1, 5,
    10 and 20 sessions. No luck try.
  7 Option implied odds and Day view IV ranges, NIFTY, asked at 09:20 on the nearest expiry that ends after today
    (an expiry ending today is skipped). ATM IV and forward from last trades in the 5 minutes before 09:20 (skew.py
    rules, rate 6.5%). The price now is the forward less the carry, as the panel takes it. Levels at -2, -1, -0.5,
    +0.5, +1, +2 sigma from it, rounded to the 50 point strike step, as the panel lists them.
      One day: sigma is read.ts dayMove (IV spread over the trading days left, options.forecast's days_left);
      touch = touchChance from now to the next session's 09:20, highs and lows included; finish = beyond the level
      at the next session's 09:20 (read.ts endAbove).
      By expiry: sigma = IV x root T, touch from now with the forward as the end, finish = beyond at the expiry
      close.
    Calibration: no band of stated odds (tenths) with 100 or more forecasts off by more than 5 points. Day view IV
    ranges: the next 09:20 price inside 1 and 2 one-day sigma (2 in 3, 19 in 20). Skill: lower Brier than the same
    formula with GARCH volatility to expiry (options.forecast, the "GARCH against IV" figure) in place of IV.
    4 tries (touch and finish, one day and by expiry).
  8 Similar days, NIFTY, the page's defaults (percent, gap and move since the open, its widths), every mark from
    09:15 to 15:15, matched only on days before the asking day. Skill: where 30 or more days match, the matched share
    that rose (next 15 minutes, next hour, to the close) has a lower Brier score than the all days share; also on
    the asks the page flags as different. 6 tries. Calibration: the matched 8 in 10 range holds within 5 points.

Pass      Calibration: within 5 points of what is said, on all scored days and in each half (2 sigma and 5 to 95
          bands: the miss rate may also not be more than twice what is said). Skill: the gain (rival's loss less the
          view's) is above zero, in both halves of the scored days, with a chance of luck under 5% after Holm's
          correction over all 31 skill tries (Newey West on daily averages, 5 lags). A view passes only if every
          mark it has passes.
Not done  Heston (its fit gate needs bid and ask, which are not stored), Next session (it scores itself on the
          page), the trade replays, other markets, costs and any trade.

Run: python -m engine.model_check prepare DIR, then npx jiti scripts/model-check.ts DIR (in apps/web), then
python -m engine.model_check score DIR OUTPUT.json.
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date, datetime, time, timedelta
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from . import analogs
from . import day_study as ds
from . import reel_study as rs
from . import skew
from .forecasting.calibration import reliability
from .forecasting.evaluation import beats, clean, holm, level
from .garch import variances
from .lake import Lake
from .options import IST, SECONDS_PER_YEAR, OptionsError, fit_garch, forecast, garch_variances, implied_forward, \
    implied_vol, smile
from .outlook import EXCHANGE_DAYS, simulate_returns
from .straddle_study import minute_of_day

START, END = "2020-01-01", "2024-11-15"                      # END is not read
LAST = date(2024, 11, 14)
FIRST = date(2021, 1, 1)
HELD_FROM, HELD_TO = date(2024, 11, 18), date(2025, 7, 9)   # Similar days' held back window, beyond the data anyway
INDICES = (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"))
LIVE_DAYS = 1430                                             # breeze.ts dailyCloses window
MONTH = 20
HORIZONS_TAB = (5, 20)                                       # view 3
MC_HORIZONS = (5, 20)                                        # view 5
MC_PATHS = 10_000
LIVE_DAYS_AHEAD = (1, 5, 10, 20)                             # view 6
LEVELS = (-2.0, -1.0, -0.5, 0.5, 1.0, 2.0)                   # view 7, as the panel lists them
RATE = 0.065
STEP = 50                                                    # NIFTY strike step; the panel rounds levels to it
ASK = 5                                                      # minute 5 is 09:20; its price is the 09:19 bar's close
LUCK = 0.05
ONE, TWO = math.erf(1 / math.sqrt(2)), math.erf(2 / math.sqrt(2))
OPTION_PREFIX = "options/market=nse/underlying=NIFTY/expiry="


# ------------------------------------------------------------------ data
def daily(bars: pa.Table) -> tuple[list[date], np.ndarray]:
    days, closes = bars["session_date"].to_pylist(), np.asarray(bars["close"].to_numpy(zero_copy_only=False), float)
    last: dict[date, float] = {}
    for d, c in zip(days, closes):
        if c > 0:
            last[d] = float(c)
    out = sorted(last)
    return out, np.array([last[d] for d in out])


def window(dates: list[date], j: int, calendar_days: int) -> int:
    """First index of the closes the app reads when asked on day `j` (the closes before it)."""
    start = dates[j] - timedelta(days=calendar_days)
    return int(np.searchsorted(np.array(dates, dtype="datetime64[D]"), np.datetime64(start)))


def halves_ok(said: np.ndarray, hit: np.ndarray, breaks: str | None = None) -> dict:
    """`level` on all days and on each half of them."""
    n = len(hit)
    whole = level(said, hit, breaks)
    parts = [level(said[:n // 2], hit[:n // 2], breaks), level(said[n // 2:], hit[n // 2:], breaks)]
    marks = [whole["passes"], *(p["passes"] for p in parts)]
    whole["halves"] = [p.get("happened") for p in parts]
    whole["passes"] = None if None in marks else all(marks)
    return whole


def qlike(actual: np.ndarray, var: np.ndarray) -> np.ndarray:
    a = np.maximum(actual, 1e-12)
    ratio = a / var
    return ratio - np.log(ratio) - 1


# ------------------------------------------------------------------ views 1 to 5 (python side)
def garch_tab(dates: list[date], closes: np.ndarray) -> dict:
    """For each asking day j (forecast for the move from close j-1 to close j) and the tab's window."""
    r = np.diff(np.log(closes))
    rows = []
    near = None
    for j in range(1, len(dates)):
        if dates[j] < FIRST:
            continue
        a = window(dates, j, EXCHANGE_DAYS)
        c = closes[a:j]
        if len(c) - 1 < 250:
            continue
        try:
            fit = fit_garch(c, 252, near)
        except OptionsError:
            continue
        near = (fit["omega"] * 1e4, fit["alpha"], fit["beta"])
        x = np.diff(np.log(c)) - fit["mu"]
        h = variances(x, fit, float(x.var()))
        ahead = garch_variances(fit, max(HORIZONS_TAB))           # the tab's `ahead`, from the same fit
        past = r[j - MONTH - 1:j - 1] if j - 1 >= MONTH else r[:j - 1]
        row = {"j": j, "next": float(h[-1]), "flat": float(x.var()), "month": float(np.mean(past ** 2)),
               "move": float(r[j - 1]), "ahead": {}, "mc": {}}
        for k in HORIZONS_TAB:
            if j - 1 + k <= len(r):
                row["ahead"][k] = (float(ahead[:k].sum()), float(r[j - 1:j - 1 + k].sum()))
        rng = np.random.default_rng(7)
        rr = np.diff(np.log(c))
        for k in MC_HORIZONS:
            if j - 1 + k > len(r):
                continue
            actual = float(r[j - 1:j - 1 + k].sum())
            row["mc"][k] = {}
            for key in ("normal", "bootstrap", "block", "garch"):
                end = simulate_returns(key, rr, k, MC_PATHS, rng, fit if key == "garch" else None).sum(axis=1)
                q = np.percentile(end, [5, 10, 25, 75, 90, 95])
                row["mc"][k][key] = [bool(q[0] <= actual <= q[5]), bool(q[1] <= actual <= q[4]), bool(q[2] <= actual <= q[3])]
        rows.append(row)
    return {"rows": rows}


def score_tab(tab: dict) -> dict:
    rows = tab["rows"]
    var = np.array([x["next"] for x in rows])
    move = np.array([x["move"] for x in rows])
    sd = np.sqrt(var)
    out = {"days": len(rows), "first": None, "last": None}
    out["1 garch tab, next session"] = {
        "inside 1 sigma": halves_ok(np.full(len(rows), ONE), (np.abs(move) <= sd).astype(float)),
        "inside 2 sigma": halves_ok(np.full(len(rows), TWO), (np.abs(move) <= 2 * sd).astype(float), "miss"),
        "skill against last 20 days": beats(qlike(move ** 2, np.array([x["month"] for x in rows])) - qlike(move ** 2, var), 1.0, halves=True),
        "skill against flat": beats(qlike(move ** 2, np.array([x["flat"] for x in rows])) - qlike(move ** 2, var), 1.0, halves=True),
    }
    high = var > np.array([x["flat"] for x in rows])
    out["2 garch tab, high or calm"] = {"high days": int(high.sum()), "calm days": int((~high).sum()),
                                        "bigger on high days": label_beats(high, move)}
    three = {}
    for k in HORIZONS_TAB:
        got = [(x["ahead"][k], x["month"]) for x in rows if k in x["ahead"]]
        v = np.array([g[0][0] for g in got]); m = np.array([g[0][1] for g in got]); month = np.array([g[1] for g in got])
        three[f"{k} sessions"] = {
            "inside 1 sigma": halves_ok(np.full(len(got), ONE), (np.abs(m) <= np.sqrt(v)).astype(float)),
            "skill against last 20 days": beats(qlike(m ** 2, k * month) - qlike(m ** 2, v), 1.0, halves=True),
        }
    out["3 garch tab, path ahead"] = three
    five = {}
    for k in MC_HORIZONS:
        for key in ("normal", "bootstrap", "block", "garch"):
            got = np.array([x["mc"][k][key] for x in rows if k in x["mc"]], dtype=float)
            five[f"{key}, {k} sessions"] = {
                "5 to 95": halves_ok(np.full(len(got), 0.9), got[:, 0], "miss"),
                "10 to 90": halves_ok(np.full(len(got), 0.8), got[:, 1]),
                "25 to 75": halves_ok(np.full(len(got), 0.5), got[:, 2]),
            }
    out["5 monte carlo tab"] = five
    return out


def label_gain(high: np.ndarray, move: np.ndarray) -> np.ndarray:
    """A daily series whose mean is above zero when high days move more than calm days: each day's squared move,
    over the average squared move, signed +1 on high days and -1 on calm ones, each side weighted by its share."""
    sq = move ** 2 / np.mean(move ** 2)
    p = high.mean()
    return np.where(high, sq / p, -sq / (1 - p)) / 2


def label_beats(high: np.ndarray, move: np.ndarray) -> dict:
    if high.all() or not high.any():
        return {"passes": None}
    out = beats(label_gain(high, move), 1.0, halves=True)
    out["ratio"] = float(np.mean(move[high] ** 2) / np.mean(move[~high] ** 2))
    return out


# ------------------------------------------------------------------ views 4 and 6 (asks for the TypeScript side)
def live_asks(dates: list[date], closes: np.ndarray) -> dict:
    """Asked at the close of day j+1 (the page still counts it as today): closes through day j, the price now is
    close j+1. Tomorrow is day j+2; paths start after close j+1."""
    r = np.diff(np.log(closes))
    usual, paths = [], []
    near = None
    for j in range(1, len(dates) - 2):
        if dates[j + 1] < FIRST:
            continue
        a = window(dates, j + 1, LIVE_DAYS)
        c = closes[a:j + 1]
        if len(c) - 1 < 250:
            continue
        try:
            fit = fit_garch(c, 252, near)
        except OptionsError:
            continue
        near = (fit["omega"] * 1e4, fit["alpha"], fit["beta"])
        x = r[j - MONTH + 1:j + 1]
        usual.append({"j": j, "fit": {k: fit[k] for k in ("omega", "alpha", "beta", "persistence", "mu", "next_var")},
                      "today": float(r[j]), "tomorrow": float(r[j + 1]), "month": float(np.mean(x ** 2)),
                      "flat": float(np.diff(np.log(c)).var())})
        ends = {k: float(math.log(closes[j + 1 + k] / closes[j + 1])) for k in LIVE_DAYS_AHEAD if j + 1 + k < len(closes)}
        paths.append({"j": j, "from": a, "to": j + 1, "ends": ends})
    return {"closes": closes.tolist(), "usual": usual, "paths": paths}


def score_live(asks: dict, answers: dict) -> dict:
    u = asks["usual"]
    var = np.array(answers["usual"]) ** 2
    move = np.array([x["tomorrow"] for x in u])
    sd = np.sqrt(var)
    out = {"4 garch live, tomorrow's usual move": {
        "inside 1 sigma": halves_ok(np.full(len(u), ONE), (np.abs(move) <= sd).astype(float)),
        "inside 2 sigma": halves_ok(np.full(len(u), TWO), (np.abs(move) <= 2 * sd).astype(float), "miss"),
        "skill against last 20 days": beats(qlike(move ** 2, np.array([x["month"] for x in u])) - qlike(move ** 2, var), 1.0, halves=True),
        "skill against flat": beats(qlike(move ** 2, np.array([x["flat"] for x in u])) - qlike(move ** 2, var), 1.0, halves=True),
    }}
    six = {}
    for i, k in enumerate(LIVE_DAYS_AHEAD):
        got = [(a["ends"][str(k)] if str(k) in a["ends"] else a["ends"].get(k), b[i]) for a, b in zip(asks["paths"], answers["paths"])]
        got = [(e, q) for e, q in got if e is not None]
        end = np.array([e for e, _ in got]); q = np.array([q for _, q in got])
        six[f"{k} sessions"] = {
            "5 to 95": halves_ok(np.full(len(got), 0.9), ((end >= q[:, 0]) & (end <= q[:, 3])).astype(float), "miss"),
            "25 to 75": halves_ok(np.full(len(got), 0.5), ((end >= q[:, 1]) & (end <= q[:, 2])).astype(float)),
        }
    out["6 monte carlo live paths"] = six
    return out


# ------------------------------------------------------------------ view 7 (options)
def atm_at(table: tuple, day: int, minute: int, T: float) -> tuple[float, float] | None:
    """ATM IV and forward of one expiry from its last trades before `minute` (minutes of the day, IST)."""
    od, om, strike, call, close = table
    keep = (od == day) & (om >= 0) & (om + skew.OPEN < minute) & (om + skew.OPEN >= minute - skew.STALE) & (close > 0)
    if not keep.any():
        return None
    last: dict[tuple[float, bool], tuple[int, float]] = {}
    for k, c, m, p in zip(strike[keep].tolist(), call[keep].tolist(), om[keep].tolist(), close[keep].tolist()):
        if (k, c) not in last or m >= last[(k, c)][0]:
            last[(k, c)] = (m, p)
    K = np.array(sorted({k for k, _ in last}))
    cp = np.array([last.get((k, True), (0, np.nan))[1] for k in K])
    pp = np.array([last.get((k, False), (0, np.nan))[1] for k in K])
    try:
        F, pairs = implied_forward(K, cp, pp, T, RATE)
    except OptionsError:
        return None
    if pairs < skew.MIN_PAIRS or not (math.isfinite(F) and F > 0):
        return None
    is_call = K >= F
    s = smile(F, K, implied_vol(np.where(is_call, cp, pp), F, K, T, RATE, is_call), T)
    return (s["atm"], F) if s and math.isfinite(s["atm"]) and s["atm"] > 0 else None


def option_asks(lake: Lake, nifty: pa.Table, dates: list[date], closes: np.ndarray) -> dict:
    m = rs.to_days(nifty)
    at = {d: i for i, d in enumerate(m.dates)}
    under = "options/market=nse/underlying=NIFTY/"
    expiries = sorted(date.fromisoformat(k[len(OPTION_PREFIX):].split("/")[0])
                      for k, _ in lake.store.list(under) if k.startswith(OPTION_PREFIX))
    expiries = [e for e in expiries if e <= LAST]
    close_at = {d: i for i, d in enumerate(dates)}
    loaded: dict[date, tuple] = {}
    asks, dropped = [], {"no expiry": 0, "no iv": 0, "no next session": 0, "no garch": 0}
    for i, today in enumerate(m.dates):
        expiry = next((e for e in expiries if e > today), None)
        if expiry is None or expiry not in at or (expiry - today).days > 10:
            dropped["no expiry"] += 1
            continue
        if i + 1 >= m.n:
            dropped["no next session"] += 1
            continue
        if expiry not in loaded:
            loaded.clear()
            data = lake.store.get(f"{OPTION_PREFIX}{expiry.isoformat()}/data.parquet")
            t = pq.read_table(io.BytesIO(data), columns=["ts", "strike", "right", "close"])
            od, om = minute_of_day(t["ts"])
            loaded[expiry] = (od, om, np.asarray(t["strike"].to_numpy(zero_copy_only=False), dtype=float),
                              np.array([r == "C" for r in t["right"].to_pylist()], dtype=bool),
                              np.asarray(t["close"].to_numpy(zero_copy_only=False), dtype=float))
        now = datetime.combine(today, time(9, 20), IST)
        end = datetime.combine(expiry, time(15, 30), IST)
        T = (end - now).total_seconds() / SECONDS_PER_YEAR
        got = atm_at(loaded[expiry], (today - date(1970, 1, 1)).days, 9 * 60 + 20, T)
        if not got:
            dropped["no iv"] += 1
            continue
        iv, F = got
        spot = F * math.exp(-RATE * T)              # the panel's price now: the forward less the carry to expiry
        j = close_at.get(today)
        if j is None or j - window(dates, j, LIVE_DAYS) < 251:
            dropped["no garch"] += 1
            continue
        try:
            g = forecast(closes[window(dates, j, LIVE_DAYS):j], 252, now.isoformat(), end.isoformat(), F, RATE, [F], paths=2000)
        except OptionsError:
            dropped["no garch"] += 1
            continue
        nxt, e = i + 1, at[expiry]
        day_up = max(float(np.nanmax(m.h[i, ASK:])), float(np.nanmax(m.h[nxt, :ASK])))
        day_down = min(float(np.nanmin(m.l[i, ASK:])), float(np.nanmin(m.l[nxt, :ASK])))
        exp_up = max(float(np.nanmax(m.h[i, ASK:])), *(float(np.nanmax(m.h[k])) for k in range(i + 1, e + 1)))
        exp_down = min(float(np.nanmin(m.l[i, ASK:])), *(float(np.nanmin(m.l[k])) for k in range(i + 1, e + 1)))
        asks.append({"date": today.isoformat(), "spot": spot, "forward": F, "iv": iv, "T": T,
                     "days_left": g["days_left"], "garch_vol": g["vol_to_expiry"],
                     "day": {"up": day_up, "down": day_down, "end": float(m.c[nxt, ASK - 1])},
                     "expiry": {"up": exp_up, "down": exp_down, "end": float(m.c[e, -1])}})
    return {"asks": asks, "levels": list(LEVELS), "step": STEP, "rate": RATE, "dropped": dropped}


def score_options(asks: dict, answers: dict) -> dict:
    """answers: per ask, per model (iv, garch), per span (day, expiry): touch and finish odds per level, and the
    one day sigma."""
    rows = asks["asks"]
    out = {"asks": len(rows), "dropped": asks["dropped"]}
    marks = {}
    for span in ("day", "expiry"):
        for what in ("touch", "finish"):
            p_iv, p_g, hit = [], [], []
            for a, ans in zip(rows, answers["odds"]):
                o = a[span]
                lv = ans["iv"][span]["levels"]
                hits = [float(o["up"] >= v) if v > a["spot"] else float(o["down"] <= v) for v in lv] if what == "touch" else \
                       [float(o["end"] > v) if v > a["spot"] else float(o["end"] < v) for v in lv]
                p_iv.append(ans["iv"][span][what]); p_g.append(ans["garch"][span][what]); hit.append(hits)
            p_iv, p_g, hit = np.array(p_iv), np.array(p_g), np.array(hit)
            table = reliability(p_iv.ravel(), hit.ravel())
            off = max((abs(b["said"] - b["happened"]) for b in table if b["count"] >= 100), default=None)
            marks[f"{what}, {'one day' if span == 'day' else 'by expiry'}"] = {
                "calibration": {"table": table, "worst band off by": off,
                                "passes": None if off is None else bool(off <= 0.05 + 1e-12)},
                "skill against garch": beats((p_g - hit) ** 2 - (p_iv - hit) ** 2, 1.0, halves=True)}
    out["7 option odds"] = marks
    sig = np.array([x["iv"]["sigma"] for x in answers["odds"]])
    gsig = np.array([x["garch"]["sigma"] for x in answers["odds"]])
    move = np.array([math.log(a["day"]["end"] / a["spot"]) for a in rows])
    out["7 day view ranges"] = {
        "iv, inside 1 sigma": halves_ok(np.full(len(rows), ONE), (np.abs(move) <= sig).astype(float)),
        "iv, inside 2 sigma": halves_ok(np.full(len(rows), TWO), (np.abs(move) <= 2 * sig).astype(float), "miss"),
        "garch, inside 1 sigma": halves_ok(np.full(len(rows), ONE), (np.abs(move) <= gsig).astype(float)),
    }
    return out


# ------------------------------------------------------------------ view 8 (Similar days)
def head(t: analogs.Table, k: int) -> analogs.Table:
    """The table cut to its first k days, which are the days before row k."""
    s = analogs.Table.__new__(analogs.Table)
    s.dates = t.dates[:k]
    for name in ("prev", "price", "usual", "close", "high", "low"):
        setattr(s, name, getattr(t, name)[:k])
    s.usual_now, s.last_close = float("nan"), float(t.close[k - 1]) if k else float("nan")
    return s


def similar(bars: pa.Table) -> dict:
    t = analogs.Table(ds.to_days(bars), analogs.previous_closes(bars), HELD_FROM, HELD_TO)
    out = {"next15": [], "hour": [], "close": []}
    for i in range(t.n):
        if t.dates[i] < FIRST or i < 1:
            continue
        past = head(t, i)
        opened, prev = float(t.price[i, 0]), float(t.prev[i])
        for mark in range(analogs.MARKS):
            now = float(t.price[i, mark])
            if not (np.isfinite(now) and now > 0):
                continue
            r = analogs.study(past, mark, "pct", "since_open", opened - prev, now - opened if mark else 0.0, prev)
            for h in r["horizons"]:
                end = {"next15": mark + 1, "hour": mark + 4, "close": analogs.MARKS}[h["key"]]
                later = float(t.price[i, end])
                if not np.isfinite(later) or h["n"] < analogs.FEW:
                    continue
                move = (later / now - 1) * 100
                out[h["key"]].append({"day": i, "p": h["up"] / h["n"], "base": h["base_up"], "up": float(move > 0),
                                      "flagged": h["verdict"] in ("more_up", "more_down"),
                                      "inside": float(h["p10"] <= move <= h["p90"])})
    return out


def by_day(rows: list[dict], value) -> np.ndarray:
    """Days x asks of `value`, NaN where a day has fewer asks."""
    days = sorted({r["day"] for r in rows})
    at = {d: i for i, d in enumerate(days)}
    width = max((sum(1 for r in rows if r["day"] == d) for d in days), default=0)
    grid = np.full((len(days), max(width, 1)), np.nan)
    fill = np.zeros(len(days), int)
    for r in rows:
        k = at[r["day"]]
        grid[k, fill[k]] = value(r)
        fill[k] += 1
    return grid


def score_similar(sim: dict) -> dict:
    out = {}
    for key, rows in sim.items():
        flagged = [r for r in rows if r["flagged"]]
        gain = lambda r: (r["base"] - r["up"]) ** 2 - (r["p"] - r["up"]) ** 2
        out[key] = {"asks": len(rows), "flagged asks": len(flagged),
                    "skill, all asks": beats(by_day(rows, gain), 1.0, halves=True),
                    "skill, flagged asks": beats(by_day(flagged, gain), 1.0, halves=True) if flagged else {"passes": None},
                    "8 in 10 range": halves_ok(by_day(rows, lambda r: 0.8), by_day(rows, lambda r: r["inside"]))}
    return {"8 similar days": out}


# ------------------------------------------------------------------ verdicts
def skill_marks(results: dict) -> list[tuple[list, dict]]:
    """Every skill try, as (path, mark). There are 31 when every index ran."""
    found = []

    def walk(node, path):
        if isinstance(node, dict):
            for k, v in node.items():
                if isinstance(v, dict) and str(k).startswith(("skill", "bigger")) and "luck" in v:
                    found.append((path + [k], v))
                elif isinstance(v, dict):
                    walk(v, path + [k])
    walk(results, [])
    return found


def verdicts(results: dict) -> dict:
    tries = skill_marks(results)
    corrected = holm([m["luck"] for _, m in tries])
    for (_, m), p in zip(tries, corrected):
        m["luck after holm"] = p
        m["passes"] = bool(m["gain"] > 0 and m["first_half"] > 0 and m["second_half"] > 0 and p < LUCK)
    return {"skill tries": len(tries)}


def view_passes(node) -> bool | None:
    """False if any mark under it failed, None if none failed but one could not be marked."""
    got = []

    def walk(n):
        if isinstance(n, dict):
            if "passes" in n:
                got.append(n["passes"])
            for v in n.values():
                walk(v)
    walk(node)
    if any(x is False for x in got):
        return False
    return None if not got or any(x is None for x in got) else True


# ------------------------------------------------------------------ run
def prepare(folder: str) -> None:
    lake = Lake.from_env()
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    for market, symbol in INDICES:
        bars = lake.read_bars(market, symbol, "1m", START, END, hours=rs.HOURS)
        dates, closes = daily(bars)
        assert dates and dates[-1] <= LAST, "read past the last allowed day"
        print("READ", symbol, len(dates), "sessions", dates[0], dates[-1], flush=True)
        tab = garch_tab(dates, closes)
        (out / f"{symbol}.tab.json").write_text(json.dumps(clean(score_tab(tab) | {"first": dates[tab["rows"][0]["j"]].isoformat(), "last": dates[tab["rows"][-1]["j"]].isoformat()})))
        (out / f"{symbol}.live.json").write_text(json.dumps(live_asks(dates, closes)))
        print("TAB AND LIVE ASKS", symbol, len(tab["rows"]), flush=True)
        if symbol == "NIFTY":
            (out / "NIFTY.options.json").write_text(json.dumps(option_asks(lake, bars, dates, closes)))
            sim = similar(bars)
            (out / "NIFTY.similar.json").write_text(json.dumps(clean(score_similar(sim))))
            print("OPTIONS AND SIMILAR", {k: len(v) for k, v in sim.items()}, flush=True)


def score(folder: str, output: str) -> None:
    d = Path(folder)
    results: dict = {}
    for _, symbol in INDICES:
        r = json.loads((d / f"{symbol}.tab.json").read_text())
        r |= score_live(json.loads((d / f"{symbol}.live.json").read_text()), json.loads((d / f"{symbol}.live.answers.json").read_text()))
        if symbol == "NIFTY":
            r |= score_options(json.loads((d / "NIFTY.options.json").read_text()), json.loads((d / "NIFTY.options.answers.json").read_text()))
            r |= json.loads((d / "NIFTY.similar.json").read_text())
        results[symbol] = r
    meta = verdicts(results)
    summary = {}
    for symbol, r in results.items():
        for view, node in r.items():
            if view[0].isdigit():
                summary.setdefault(view, {})[symbol] = view_passes(node)
    final = clean({"meta": meta, "summary": summary, "results": results})
    Path(output).write_text(json.dumps(final, indent=1))
    print(json.dumps(final["summary"], indent=1))
    print(json.dumps(final, indent=1)[:200000])


if __name__ == "__main__":
    if sys.argv[1] == "prepare":
        prepare(sys.argv[2])
    else:
        score(sys.argv[2], sys.argv[3])
