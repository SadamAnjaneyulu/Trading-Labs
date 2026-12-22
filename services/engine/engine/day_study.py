"""What a trader can be told at 09:15 about the day ahead, and again after 15, 30 and 60 minutes: will it trend or
stay in a range, and how far can it go? Every number for a day is worked out from earlier days plus what has
already printed that day, then compared with what happened.

The rules below were fixed before the first run on real data.

Data      NIFTY (primary), BANKNIFTY and SENSEX (same rules, each fitted on itself): stored 1 minute spot index
          bars, 09:15 to 15:30, built into 5 minute bars by clock time, up to but not including 2024-11-18, where
          NIFTY's held back days start. A 5 minute slot with no minute bar is a flat bar at the last price, so no
          later price moves into an earlier slot. Sessions with fewer than 70 of the 75 slots, or without the
          09:15 minute, are left out. India VIX is its previous close.
Labels    Trend day: the close is at least half of the day's high to low distance away from the 09:15 open.
          Range day: anything else. Strong trend day: at least 0.7 of it. At 09:30, 09:45 and 10:15 the same is
          also asked of the rest of the day, from the price at that moment.
Chance    A ridge logistic regression on the fixed list of features below, fitted on earlier days, refitted every
          20 days. A "trend call" is a chance in the top third of the last 250 chances given, a "range call" one in
          the bottom third.
Pass      A trend or range chance is useful only if its Brier score beats the past share of trend days by more than
          luck (one sided, Newey-West, p below 0.05 divided by the 8 calls made).
Distance  The day's variance from the 09:15 open is forecast by a regression on the last day, week and month, India
          VIX, the size of the opening gap and Thursday, refitted daily. One standard deviation of the move to the
          close is that forecast scaled by how large past moves were against it. Each level's stated chance is how
          often it happened on earlier days.
Trader    What the days did under each call. No option profit is worked out: that needs option prices.

It writes nothing to the lake. Run: python -m engine.day_study OUTPUT.json
"""
from __future__ import annotations

import base64
import gzip
import json
import math
import sys
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import pyarrow as pa

from .groww_history import GrowwApi, _candle_params, _rows
from .lake import Lake
from .nextday import qlike
from .vol_study import HOURS, START, CUT, _clean, newey_west_chance

BARS_A_DAY, LEAST_BARS = 75, 70
OPEN_UTC = 3 * 3600 + 45 * 60                                   # 09:15 in India, in seconds after UTC midnight
TIMES = {"09:15": 0, "09:30": 3, "09:45": 6, "10:15": 12}       # label: 5 minute bars already printed
TREND, STRONG = 0.5, 0.7
FIT_VARIANCE, FIT_CHANCE, REFIT, PAST, LEAST, RIDGE = 100, 200, 20, 250, 60, 1.0
CALLS = 8                                                       # trend chances tried, for the pass bar
LEVELS = (1, 2)
NAMES = ("yesterday's trendiness", "trendiness of the last 5 days", "yesterday's range against the month's",
         "gap size", "expected size of today's move", "VIX against its past year", "VIX change yesterday",
         "yesterday's close near an end of its range", "Thursday", "last 5 days' move against usual")
LATE_NAMES = ("trendiness so far", "distance from the open so far", "range so far")


@dataclass
class Days:
    dates: list
    o: np.ndarray            # days x 75, NaN after the last bar of a short day
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    bars: np.ndarray         # bars each day has
    filled: int = 0          # days with at least one slot that had no minute bar

    @property
    def n(self) -> int:
        return len(self.dates)


# ------------------------------------------------------------------ data
def to_days(t) -> Days:
    """1 minute bars in time order, built into 5 minute bars by the clock: slot 0 is 09:15 to 09:20."""
    days = t["session_date"].to_pylist()
    second = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    slot = (second % 86400 - OPEN_UTC) // 300
    cols = {k: np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "high", "low", "close")}
    first = [0] + [i for i in range(1, len(days)) if days[i] != days[i - 1]] + [len(days)]
    dates, rows, bars, filled = [], {k: [] for k in cols}, [], 0
    for a, z in zip(first[:-1], first[1:]):
        at = slot[a:z]
        inside = (at >= 0) & (at < BARS_A_DAY)
        have, start = np.unique(at[inside], return_index=True)
        if len(have) < LEAST_BARS or (second[a:z][inside][0] % 86400 - OPEN_UTC) >= 60:   # no 09:15 minute: no open
            continue
        o, h, l, c = (cols[k][a:z][inside] for k in cols)
        last = int(have[-1]) + 1
        day = {k: np.full(BARS_A_DAY, np.nan) for k in cols}
        day["open"][have] = o[start]
        day["high"][have] = np.maximum.reduceat(h, start)
        day["low"][have] = np.minimum.reduceat(l, start)
        day["close"][have] = c[np.r_[start[1:], len(c)] - 1]
        for j in range(1, last):
            if np.isnan(day["close"][j]):
                for k in cols:
                    day[k][j] = day["close"][j - 1]
        dates.append(days[a])
        bars.append(last)
        filled += len(have) < last
        for k in cols:
            rows[k].append(day[k])
    return Days(dates, *(np.array(rows[k]) for k in cols), np.array(bars), int(filled))


def load(lake: Lake, market: str, symbol: str) -> Days:
    return to_days(lake.read_bars(market, symbol, "1m", START, CUT, hours=HOURS))


def vix_closes(lake: Lake) -> tuple[dict[date, float], str]:
    """India VIX at each close: from the lake if it is stored there, otherwise Groww's daily candles."""
    cut = date.fromisoformat(CUT[:10])
    t = lake.read_bars("nse", "INDIAVIX", "1m", START, CUT, hours=HOURS)
    out = {d: float(v) for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist())}   # last bar wins
    if len(out) > 1000:
        return out, "stored minute bars"
    api, out, a = GrowwApi.from_env(), {}, date.fromisoformat(START[:10])
    while a < cut:
        b = min(a + timedelta(days=179), cut - timedelta(days=1))
        for r in _rows(api.get("historical/candles", _candle_params("NSE", "CASH", "NSE-INDIAVIX", a, b, "1day"))):
            if r[4] is not None:
                out[date.fromisoformat(r[0][:10])] = float(r[4])
        a = b + timedelta(days=1)
    if len(out) < 1000:
        raise RuntimeError(f"India VIX has only {len(out)} days")
    return out, "Groww daily candles"


# ------------------------------------------------------------------ what each day did
def shape(d: Days) -> dict:
    """Open, high, low, close and variance of every day, and of the rest of it from each time."""
    at = np.arange(d.n)
    open_, close = d.o[:, 0], d.c[at, d.bars - 1]
    moves = np.diff(np.log(np.column_stack([open_, d.c])), axis=1)
    out = {"open": open_, "close": close, "high": np.nanmax(d.h, axis=1), "low": np.nanmin(d.l, axis=1),
           "rv": np.nansum(moves ** 2, axis=1)}
    for label, k in TIMES.items():
        price = open_ if k == 0 else d.c[:, k - 1]
        hi, lo = np.nanmax(d.h[:, k:], axis=1), np.nanmin(d.l[:, k:], axis=1)
        out[label] = {"price": price, "high": hi, "low": lo, "rv": np.nansum(moves[:, k:] ** 2, axis=1),
                      "rv_so_far": np.nansum(moves[:, :k] ** 2, axis=1),
                      "eff": np.abs(close - price) / np.maximum(hi - lo, 1e-9)}
        if k:
            top, bottom = np.nanmax(d.h[:, :k], axis=1), np.nanmin(d.l[:, :k], axis=1)
            out[label] |= {"eff_so_far": np.abs(price - open_) / np.maximum(top - bottom, 1e-9),
                           "range_so_far": np.log(top / bottom)}
    return out


# ------------------------------------------------------------------ walking forward
def walk_ols(X: np.ndarray, y: np.ndarray, least: int) -> tuple[np.ndarray, np.ndarray]:
    """Each day's prediction from a line fitted on earlier days, and that fit's residual variance."""
    n = len(y)
    out, spread = np.full(n, np.nan), np.full(n, np.nan)
    ok = np.isfinite(X).all(axis=1) & np.isfinite(y)
    for t in range(n):
        use = ok[:t]
        if use.sum() >= least and np.isfinite(X[t]).all():
            beta = np.linalg.lstsq(X[:t][use], y[:t][use], rcond=None)[0]
            out[t], spread[t] = X[t] @ beta, np.var(y[:t][use] - X[:t][use] @ beta)
    return out, spread


def logistic(X: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Ridge logistic regression by Newton's method. The first column is the constant and is not shrunk."""
    beta = np.zeros(X.shape[1])
    penalty = np.r_[0.0, np.full(X.shape[1] - 1, RIDGE)]
    for _ in range(25):
        p = 1 / (1 + np.exp(-np.clip(X @ beta, -30, 30)))
        step = np.linalg.solve((X * (p * (1 - p))[:, None]).T @ X + np.diag(penalty + 1e-9),
                               X.T @ (y - p) - penalty * beta)
        beta += step
        if np.abs(step).max() < 1e-7:
            break
    return beta


def walk_chance(F: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Each day's chance that y is true, from earlier days only."""
    n = len(y)
    out = np.full(n, np.nan)
    ok = np.isfinite(F).all(axis=1)
    beta = None
    for t in range(n):
        use = ok[:t]
        if use.sum() < FIT_CHANCE or not ok[t]:
            continue
        if beta is None or t % REFIT == 0:
            A, b = F[:t][use], y[:t][use].astype(float)
            mean, sd = A.mean(axis=0), np.where(A.std(axis=0) > 0, A.std(axis=0), 1.0)
            beta = logistic(np.column_stack([np.ones(len(A)), (A - mean) / sd]), b)
        out[t] = 1 / (1 + math.exp(-float(np.clip(beta[0] + ((F[t] - mean) / sd) @ beta[1:], -30, 30))))
    return out


def past_share(y: np.ndarray, known: np.ndarray) -> np.ndarray:
    """For each day, the share of earlier known days on which y was true."""
    have = np.r_[0, np.cumsum(known)][:-1]
    hits = np.r_[0, np.cumsum(np.where(known, y, 0))][:-1]
    return np.where(have >= LEAST, hits / np.maximum(have, 1), np.nan)


def past_scale(z: np.ndarray) -> np.ndarray:
    """For each day, the root mean square of the earlier values."""
    known = np.isfinite(z)
    return np.sqrt(past_share_of_mean(np.where(known, z, 0) ** 2, known))


def past_share_of_mean(v: np.ndarray, known: np.ndarray) -> np.ndarray:
    have = np.r_[0, np.cumsum(known)][:-1]
    total = np.r_[0, np.cumsum(np.where(known, v, 0))][:-1]
    return np.where(have >= LEAST, total / np.maximum(have, 1), np.nan)


def past_rank(x: np.ndarray) -> np.ndarray:
    """Where each value ranks among the PAST earlier ones, 0 to 1."""
    out = np.full(len(x), np.nan)
    for t in range(len(x)):
        past = x[:t][np.isfinite(x[:t])][-PAST:]
        if len(past) >= LEAST and np.isfinite(x[t]):
            out[t] = float((past <= x[t]).mean())
    return out


def mean_before(x: np.ndarray, k: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(k, len(x)):
        out[t] = x[t - k:t].mean()
    return out


def lag(x: np.ndarray, k: int = 1) -> np.ndarray:
    return np.r_[np.full(k, np.nan), x[:-k]]


# ------------------------------------------------------------------ forecasts
def design(dates: list, rv: np.ndarray, gap: np.ndarray, vix: np.ndarray) -> tuple[np.ndarray, dict]:
    """The regression's inputs for each day, all known at its open. The last day's own rv is never used."""
    thursday = np.array([x.weekday() == 3 for x in dates], dtype=float)
    month, week = mean_before(rv, 22), mean_before(rv, 5)
    implied = (lag(vix) / 100) ** 2 / 252
    X = np.column_stack([np.ones(len(dates)), lag(np.log(rv)), np.log(week), np.log(month), np.log(implied),
                         np.abs(gap) / np.sqrt(month), thursday])
    return X, {"vix": implied, "month": month, "yesterday": lag(rv), "thursday": thursday}


def morning(d: Days, s: dict, vix: np.ndarray) -> dict:
    """Expected variance of the session from its open, with simpler answers to compare against."""
    rv = np.maximum(s["rv"], 1e-12)
    gap = np.r_[np.nan, np.log(s["open"][1:] / s["close"][:-1])]
    X, other = design(d.dates, rv, gap, vix)
    fit, spread = walk_ols(X, np.log(rv), FIT_VARIANCE)
    return {"model": np.exp(fit + spread / 2), "gap": gap} | other


def features(d: Days, s: dict, m: dict, vix: np.ndarray) -> np.ndarray:
    """The fixed list in NAMES, all known at 09:15."""
    sigma = np.sqrt(m["model"])
    day_eff = s["09:15"]["eff"]
    width = np.log(s["high"] / s["low"])
    past_median = np.full(d.n, np.nan)
    for t in range(d.n):
        past = sigma[:t][np.isfinite(sigma[:t])][-PAST:]
        if len(past) >= 20:
            past_median[t] = np.median(past)
    where = (s["close"] - s["low"]) / np.maximum(s["high"] - s["low"], 1e-9)
    five = np.full(d.n, np.nan)
    five[6:] = np.abs(np.log(s["close"][5:-1] / s["close"][:-6]))
    return np.column_stack([
        lag(day_eff), mean_before(day_eff, 5), np.log(lag(width) / mean_before(width, 22)),
        np.abs(m["gap"]) / sigma, np.log(sigma / past_median), past_rank(lag(vix)), lag(vix) - lag(vix, 2),
        lag(np.abs(2 * where - 1)), m["thursday"], five / (sigma * math.sqrt(5))])


# ------------------------------------------------------------------ scoring the trend calls
def auc(p: np.ndarray, y: np.ndarray) -> float:
    """The chance that a true day was given a higher number than a false one."""
    order = np.argsort(p, kind="stable")
    rank = np.empty(len(p))
    values = p[order]
    i = 0
    while i < len(p):
        j = i
        while j + 1 < len(p) and values[j + 1] == values[i]:
            j += 1
        rank[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    yes = y.sum()
    return float((rank[y].sum() - yes * (yes + 1) / 2) / (yes * (len(y) - yes))) if 0 < yes < len(y) else math.nan


def score_call(p: np.ndarray, y: np.ndarray, base: np.ndarray, use: np.ndarray) -> dict:
    third = past_rank(p)
    at = use & np.isfinite(p) & np.isfinite(base)
    P, Y, B, R = p[at], y[at], base[at], third[at]
    mine, theirs = (P - Y) ** 2, (B - Y) ** 2
    groups = {}
    for name, pick in (("range call", R <= 1 / 3), ("no call", (R > 1 / 3) & (R <= 2 / 3)),
                       ("trend call", R > 2 / 3)):
        groups[name] = {"days": int(pick.sum()), "said": float(P[pick].mean()) if pick.any() else None,
                        "trended": float(Y[pick].mean()) if pick.any() else None}
    luck = newey_west_chance(theirs - mine)
    return {"days": int(at.sum()), "share": float(Y.mean()), "brier": float(mine.mean()),
            "brier_base": float(theirs.mean()), "skill": float(1 - mine.mean() / theirs.mean()), "luck": luck,
            "useful": bool(luck < 0.05 / CALLS), "auc": auc(P, Y),
            "right": float(((P > 0.5) == Y).mean()), "right_if_always_common": float(max(Y.mean(), 1 - Y.mean())),
            "calls": groups}


# ------------------------------------------------------------------ distance
def reach(price: np.ndarray, high: np.ndarray, low: np.ndarray, close: np.ndarray, var: np.ndarray,
          use: np.ndarray) -> tuple[dict, np.ndarray]:
    """Levels at 1 and 2 standard deviations around `price`: what was said from earlier days and what happened.
    Returns each day's standard deviation of the log move to the close too."""
    raw = np.sqrt(var)
    sigma = past_scale(np.log(close / price) / raw) * raw
    up, down, end = np.log(high / price), np.log(price / low), np.log(close / price)
    known = np.isfinite(sigma)
    rows = []
    with np.errstate(invalid="ignore"):
        events = [(f"close within {k} sd", np.abs(end) <= k * sigma) for k in LEVELS]
        events += [(f"high goes {k} sd above", up >= k * sigma) for k in LEVELS]
        events += [(f"low goes {k} sd below", down >= k * sigma) for k in LEVELS]
    at = use & known
    half = np.flatnonzero(at)[at.sum() // 2]
    for name, hit in events:
        said = past_share(hit, known)
        rows.append({"event": name, "said": float(said[at].mean()), "happened": float(hit[at].mean()),
                     "first_half": float(hit[at & (np.arange(len(hit)) < half)].mean()),
                     "second_half": float(hit[at & (np.arange(len(hit)) >= half)].mean())})
    with np.errstate(invalid="ignore"):
        typical = {"high_median_sd": float(np.median((up / sigma)[at])), "low_median_sd": float(np.median((down / sigma)[at])),
                   "sd_percent": float(100 * np.median(sigma[at]))}
    return {"days": int(at.sum()), "rows": rows} | typical, sigma


def distance_errors(rv: np.ndarray, forecasts: dict[str, np.ndarray], use: np.ndarray) -> dict:
    """The score of each variance forecast, every one rescaled by how it sat against earlier days."""
    level = {}
    for name, f in forecasts.items():
        ratio = rv / f
        level[name] = f * past_share_of_mean(ratio, np.isfinite(ratio))
    at = use & np.all([np.isfinite(v) for v in level.values()], axis=0)
    loss = {k: qlike(np.maximum(rv[at], 1e-12), v[at]) for k, v in level.items()}
    ours = next(iter(loss))
    return {"days": int(at.sum()), "rows": {k: {"error": float(v.mean()),
            "luck": None if k == ours else newey_west_chance(v - loss[ours])} for k, v in loss.items()}}


def trader_table(s: dict, sigma: np.ndarray, group: np.ndarray, names: tuple, use: np.ndarray) -> list[dict]:
    """What the days did under each call."""
    out = []
    moved = np.abs(s["close"] - s["open"])
    for k, name in enumerate(names):
        m = use & (group == k)
        if not m.any():
            out.append({"call": name, "days": 0})
            continue
        out.append({"call": name, "days": int(m.sum()),
                    "move_points": float(np.median(moved[m])), "move_percent": float(100 * np.median(moved[m] / s["open"][m])),
                    "range_points": float(np.median((s["high"] - s["low"])[m])),
                    "range_percent": float(100 * np.median(((s["high"] - s["low"]) / s["open"])[m])),
                    "trended": float((s["09:15"]["eff"][m] >= TREND).mean()),
                    "moved_over_1_percent": float((moved[m] / s["open"][m] > 0.01).mean()),
                    "closed_beyond_1sd": float((np.abs(np.log(s["close"][m] / s["open"][m])) > sigma[m]).mean())})
    return out


def thirds(rank: np.ndarray) -> np.ndarray:
    return np.where(~np.isfinite(rank), -1, np.where(rank <= 1 / 3, 0, np.where(rank > 2 / 3, 2, 1)))


# ------------------------------------------------------------------ one instrument
def predict(d: Days, vix_by_day: dict[date, float]) -> dict:
    """Every chance and every expected variance, each made with what was known at its time of day."""
    s = shape(d)
    vix = np.array([vix_by_day.get(x, np.nan) for x in d.dates])
    m = morning(d, s, vix)
    F = features(d, s, m, vix)
    day_trend = s["09:15"]["eff"] >= TREND
    labels = {"09:15 day": day_trend, "09:15 strong": s["09:15"]["eff"] >= STRONG}
    chances = {k: walk_chance(F, v) for k, v in labels.items()}
    sigma0 = np.sqrt(m["model"])
    variance = {"09:15": m["model"]}
    for label, k in TIMES.items():
        if not k:
            continue
        x = s[label]
        late = np.column_stack([x["eff_so_far"], np.abs(np.log(x["price"] / s["open"])) / sigma0, x["range_so_far"] / sigma0])
        G = np.column_stack([F, late])
        labels[f"{label} day"], labels[f"{label} rest"] = day_trend, x["eff"] >= TREND
        chances[f"{label} day"] = walk_chance(G, labels[f"{label} day"])
        chances[f"{label} rest"] = walk_chance(G, labels[f"{label} rest"])
        X = np.column_stack([np.ones(d.n), np.log(np.maximum(x["rv_so_far"], 1e-12)), np.log(m["model"]), np.log(m["vix"])])
        fit, spread = walk_ols(X, np.log(np.maximum(x["rv"], 1e-12)), FIT_VARIANCE)
        variance[label] = np.exp(fit + spread / 2)
    return {"s": s, "m": m, "labels": labels, "chances": chances, "variance": variance}


def study(d: Days, vix_by_day: dict[date, float]) -> dict:
    p = predict(d, vix_by_day)
    s, m, labels, chances, variance = (p[k] for k in ("s", "m", "labels", "chances", "variance"))
    everyone = np.ones(d.n, dtype=bool)
    day_trend, sigma0 = labels["09:15 day"], np.sqrt(m["model"])
    # Everything is scored on the same days: from the first one that has every chance.
    start = int(np.flatnonzero(np.all([np.isfinite(p) for p in chances.values()], axis=0))[0])
    use = everyone & (np.arange(d.n) >= start)
    calls = {k: score_call(p, labels[k], past_share(labels[k], everyone), use) for k, p in chances.items()}

    levels, errors = {}, {}
    levels["09:15"], sigma = reach(s["open"], s["high"], s["low"], s["close"], m["model"], use)
    errors["09:15"] = distance_errors(s["rv"], {"This forecast": m["model"], "India VIX alone": m["vix"],
                                                "Last month's average": m["month"], "Same as yesterday": m["yesterday"]}, use)
    for label, k in TIMES.items():
        if not k:
            continue
        x = s[label]
        levels[label], _ = reach(x["price"], x["high"], x["low"], s["close"], variance[label], use)
        errors[label] = distance_errors(x["rv"], {"Updated with the morning's bars": variance[label],
                                                  "09:15 forecast only": m["model"]}, use)

    size = thirds(past_rank(sigma0))
    call = thirds(past_rank(chances["09:15 day"]))
    implied_sd = np.sqrt(m["vix"])
    against = thirds(past_rank(np.sqrt(m["model"]) / implied_sd))
    with np.errstate(invalid="ignore"):
        vix_rows = []
        for k, name in enumerate(("we expect much less than VIX", "about usual", "we expect more than VIX")):
            pick = use & (against == k)
            ratio = np.abs(np.log(s["close"] / s["open"]))[pick] / implied_sd[pick]
            vix_rows.append({"call": name, "days": int(pick.sum()), "move_over_vix": float(np.mean(ratio)),
                             "moved_past_vix": float((ratio > 1).mean())})

    last = d.n - 1
    point = lambda k: float(s["open"][last] * math.exp(k * sigma[last]))
    return {
        "sessions": d.n, "sessions_with_a_missing_slot": d.filled, "first": d.dates[0].isoformat(), "last": d.dates[-1].isoformat(),
        "scored_from": d.dates[start].isoformat(), "scored_days": int(use.sum()),
        "trend_share_all_days": float(day_trend.mean()), "strong_share_all_days": float(labels["09:15 strong"].mean()),
        "calls": calls, "levels": levels, "errors": errors,
        "by_trend_call": trader_table(s, sigma, call, ("range call", "no call", "trend call"), use),
        "by_size_call": trader_table(s, sigma, size, ("calm", "normal", "wild"), use),
        "against_vix": vix_rows,
        "example": {"date": d.dates[last].isoformat(), "open": float(s["open"][last]),
                    "sd_points": float(s["open"][last] * math.expm1(sigma[last])),
                    "levels": {f"{k:+d}": point(k) for k in (-2, -1, 1, 2)},
                    "trend_chance": float(chances["09:15 day"][last]), "high": float(s["high"][last]),
                    "low": float(s["low"][last]), "close": float(s["close"][last])},
        "chances_915": [None if not use[i] else round(float(chances["09:15 day"][i]), 3) for i in range(d.n)],
    }


def run(lake: Lake) -> dict:
    vix, source = vix_closes(lake)
    out = {"vix_source": source, "vix_days": len(vix), "features": list(NAMES), "late_features": list(LATE_NAMES)}
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX")):
        out[symbol] = study(load(lake, market, symbol), vix)
        print(f"{symbol}: {out[symbol]['sessions']} sessions, {out[symbol]['scored_days']} scored", flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as f:
        json.dump(result, f, allow_nan=False)
    packed = base64.b64encode(gzip.compress(json.dumps(result, separators=(",", ":")).encode())).decode()
    print("RESULT-BEGIN")             # the whole result, so it can be read back from the job log
    for i in range(0, len(packed), 4000):
        print(packed[i:i + 4000])
    print("RESULT-END")
