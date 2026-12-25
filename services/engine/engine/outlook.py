"""Preparing for the next session from stored bars: levels and how they have held, ranges, probabilities
and Monte Carlo. The volatility forecast and the levels from it are in nextday.py. Every figure is counted on past sessions and comes with its count. Nothing here is a signal."""
from __future__ import annotations

import math
from datetime import date, datetime, timedelta, timezone
from typing import Literal

import numpy as np
import pyarrow as pa
from fastapi import HTTPException
from pydantic import Field

from . import implied_realized, nextday
from .api import Strict, app
from .funded import wilson
from .lake import ON_DEMAND, Lake
from .recent import MOST, Bars, topped
from .options import MIN_GARCH_RETURNS, fit_garch

US_FUTURES = {"cme", "cbot", "comex", "nymex", "ice_us", "cfe"}
HOURS = {"nse": "09:15-15:30 Asia/Kolkata", "bse": "09:15-15:30 Asia/Kolkata"}
US_CASH_HOURS = "09:30-16:00 America/New_York"
US_CASH = {"nyse", "nasdaq", "amex", "arca", "iex", "us", "us_equities", "cboe"}
EXCHANGE_DAYS, CRYPTO_DAYS = 760, 420     # calendar days read back
MIN_SESSIONS = 60
MIN_TOUCHES = 30
NULL_RUNS, NULL_RUNS_MAX = 200, 999      # the longer run is needed to get under the bar below
BARRIER = 0.25          # share of a usual day's range the price must move to count as held or broken
NEAR = 0.05             # a level this close to the open has no side, so that day is left out
EWMA = 0.94


# ------------------------------------------------------------------ sessions
class Sessions:
    """Complete past sessions as daily arrays, plus their intraday bars."""

    def __init__(self, table: pa.Table, step_minutes: int, before: date):
        if table.num_rows == 0:
            raise ValueError("No 1 minute bars are stored for this instrument in that period. This view needs 1 minute bars.")
        ts = table["ts"].cast(pa.timestamp("us", tz="UTC")).cast(pa.int64()).to_numpy()
        day = table["session_date"].cast(pa.int32()).to_numpy()
        o, h, l, c, v = (np.asarray(table[k].to_numpy(zero_copy_only=False), dtype=float)
                         for k in ("open", "high", "low", "close", "volume"))
        v = np.nan_to_num(v)
        ok = (day < (before - date(1970, 1, 1)).days) & np.isfinite(o + h + l + c) & (l > 0) & (h >= l)
        order = np.argsort(ts[ok], kind="stable")
        ts, day, o, h, l, c, v = (x[ok][order] for x in (ts, day, o, h, l, c, v))
        if not len(ts):
            raise ValueError("No bars are stored before that date.")

        # Bars of `step_minutes`, never across two sessions.
        first = np.r_[True, day[1:] != day[:-1]]
        session_open = ts[np.flatnonzero(first)][np.cumsum(first) - 1]
        bucket = (ts - session_open) // (step_minutes * 60_000_000)
        start = np.flatnonzero(first | np.r_[True, bucket[1:] != bucket[:-1]])
        end = np.r_[start[1:], len(ts)] - 1
        ts, day, o, c = ts[start], day[start], o[start], c[end]
        h, l, v = np.maximum.reduceat(h, start), np.minimum.reduceat(l, start), np.add.reduceat(v, start)

        days, at, count = np.unique(day, return_index=True, return_counts=True)
        full = count >= 0.9 * np.median(count)          # short and broken sessions are left out
        self.dropped = int((~full).sum())
        rows = [np.arange(a, a + n) for a, n, keep in zip(at, count, full) if keep]
        self.dates = [str(np.datetime64(int(d), "D")) for d in days[full]]
        self.n = len(rows)
        if self.n < MIN_SESSIONS:
            raise ValueError(f"This needs at least {MIN_SESSIONS} complete sessions and found {self.n}.")
        self.rows = rows
        self.ts, self.o5, self.h5, self.l5, self.c5, self.v5 = ts, o, h, l, c, v
        self.O = np.array([o[r[0]] for r in rows])
        self.H = np.array([h[r].max() for r in rows])
        self.L = np.array([l[r].min() for r in rows])
        self.C = np.array([c[r[-1]] for r in rows])
        width = max(len(r) for r in rows)
        self.HI, self.LO = np.full((self.n, width), -np.inf), np.full((self.n, width), np.inf)
        for i, r in enumerate(rows):
            self.HI[i, :len(r)], self.LO[i, :len(r)] = h[r], l[r]
        self.by_volume = bool((v > 0).mean() > 0.5)
        # Usual day range as a share of price, from the 20 sessions before each day. Index n is the next session.
        share = (self.H - self.L) / self.C
        self.usual = np.array([np.median(share[max(0, i - 20):i]) if i >= 5 else np.nan for i in range(self.n + 1)])


def load(market: str, symbol: str, before: date, recent: Bars | None = None) -> tuple[Sessions, int]:
    lake = Lake.from_env()
    crypto = market in ON_DEMAND
    step = 15 if crypto else 5
    start = datetime.combine(before - timedelta(days=CRYPTO_DAYS if crypto else EXCHANGE_DAYS), datetime.min.time(), timezone.utc)
    end = datetime.combine(before + timedelta(days=1), datetime.min.time(), timezone.utc)
    hours = HOURS.get(market) or (US_CASH_HOURS if market in US_CASH else None)
    if crypto:
        table = lake.read_bars(market, symbol, f"{step}m", start.isoformat(), end.isoformat())
    else:
        table = lake.read_bars(market, symbol, "1m", start.isoformat(), end.isoformat(), hours=hours)
    if market in ("nse", "bse"):
        table = topped(table, recent, before)
    return Sessions(table, step, before), step


# ------------------------------------------------------------------- levels
LEVELS = {
    "poc": "Most traded price",
    "value_high": "Top of the value area",
    "value_low": "Bottom of the value area",
}


# Testing several kinds of level means one looks good by luck now and then, so the bar is divided by their count.
BAR = 0.05 / len(LEVELS)


def volume_profile(low: np.ndarray, high: np.ndarray, weight: np.ndarray, bins: int = 50) -> tuple[float, float, float]:
    """(most traded price, value area low, value area high). Each bar's weight is spread over its own range."""
    lo, hi = float(low.min()), float(high.max())
    if hi <= lo:
        return lo, lo, hi
    width = (hi - lo) / bins
    a = np.clip(((low - lo) / width).astype(int), 0, bins - 1)
    b = np.clip(((high - lo) / width).astype(int), 0, bins - 1)
    share = weight / (b - a + 1)
    steps = np.zeros(bins + 1)
    np.add.at(steps, a, share)
    np.add.at(steps, b + 1, -share)
    hist = np.cumsum(steps)[:bins]
    top = int(hist.argmax())
    left, right, have, goal = top, top, hist[top], 0.7 * hist.sum()
    while have < goal and (left > 0 or right < bins - 1):
        down = hist[left - 1] if left > 0 else -1.0
        up = hist[right + 1] if right < bins - 1 else -1.0
        if up >= down:
            right += 1
            have += up
        else:
            left -= 1
            have += down
    return lo + (top + 0.5) * width, lo + left * width, lo + (right + 1) * width


def level_table(s: Sessions, k: int) -> dict[str, np.ndarray]:
    """The volume profile of the `k` sessions before each day. Index s.n is the next session."""
    out = {key: np.full(s.n + 1, np.nan) for key in LEVELS}
    for t in range(k, s.n + 1):
        r = np.concatenate(s.rows[t - k:t])
        weight = s.v5[r] if s.by_volume else np.ones(len(r))
        out["poc"][t], out["value_low"][t], out["value_high"][t] = volume_profile(s.l5[r], s.h5[r], weight)
    return out


def outcomes(high: np.ndarray, low: np.ndarray, level: np.ndarray, barrier: np.ndarray) -> tuple[int, int, int]:
    """(held, broke, neither) for levels approached from below. A level holds when, after the first touch,
    price falls `barrier` under it before it rises `barrier` over it. Both inside one bar counts as broke,
    because the order inside a bar is not known."""
    width = high.shape[1]
    touched = high >= level[:, None]
    any_touch = touched.any(axis=1)
    if not any_touch.any():
        return 0, 0, 0
    high, low, level, barrier = high[any_touch], low[any_touch], level[any_touch], barrier[any_touch]
    first = touched[any_touch].argmax(axis=1)
    col = np.arange(width)[None, :]
    breaks = (high >= (level + barrier)[:, None]) & (col >= first[:, None])
    holds = (low <= (level - barrier)[:, None]) & (low < np.inf) & (col > first[:, None])
    at_break = np.where(breaks.any(axis=1), breaks.argmax(axis=1), width)
    at_hold = np.where(holds.any(axis=1), holds.argmax(axis=1), width)
    held = int((at_hold < at_break).sum())
    broke = int(((at_break <= at_hold) & (at_break < width)).sum())
    return held, broke, len(level) - held - broke


def approach(s: Sessions, days: np.ndarray, level: np.ndarray) -> tuple[int, int, int]:
    """Counts touches from the side the session opened on. Support is read as resistance on flipped prices."""
    o, scale = s.O[days], s.usual[days] * s.O[days]
    total = np.zeros(3, dtype=int)
    for sign in (1, -1):
        side = (sign * (level - o)) > NEAR * scale
        if side.any():
            rows = days[side]
            high = s.HI[rows] if sign == 1 else -s.LO[rows]
            low = s.LO[rows] if sign == 1 else -s.HI[rows]
            # Flipped padding: -inf stays "no bar" for the high, inf stays "no bar" for the low.
            total += outcomes(high, low, sign * level[side], BARRIER * scale[side])
    return int(total[0]), int(total[1]), int(total[2])


def test_level(s: Sessions, values: np.ndarray, start: int, rng: np.random.Generator) -> dict:
    """How often this kind of level held on past sessions, against lines at the same distances from the open
    that were taken from other days. If the real level is nothing special the two rates are alike."""
    days = np.arange(start, s.n)
    days = days[np.isfinite(values[days]) & np.isfinite(s.usual[days]) & (s.usual[days] > 0)]
    if not len(days):
        return {"days": 0, "touches": 0, "held": 0, "resolved": 0, "rate": None, "low": None, "high": None, "random": None, "p": None}
    level = values[days]
    held, broke, neither = approach(s, days, level)
    n = held + broke
    rate = held / n if n else None
    offset = (level - s.O[days]) / (s.usual[days] * s.O[days])
    null, beat = [], 0
    if n >= MIN_TOUCHES:
        for i in range(NULL_RUNS_MAX):
            # Past the first batch, go on only while the result could still pass.
            if i >= NULL_RUNS and (1 + beat) / (1 + NULL_RUNS_MAX) > BAR:
                break
            fake = s.O[days] * (1 + rng.permutation(offset) * s.usual[days])
            a, b, _ = approach(s, days, fake)
            if a + b:
                null.append(a / (a + b))
                beat += null[-1] >= rate
    lo, hi = wilson(rate, n) if n else (None, None)
    return {
        "days": int(len(days)), "touches": held + broke + neither, "held": held, "resolved": n, "rate": rate, "low": lo, "high": hi,
        "random": float(np.mean(null)) if null else None,
        "p": float((1 + beat) / (1 + len(null))) if null else None,
    }


def levels(s: Sessions, k: int, seed: int = 7) -> list[dict]:
    table = level_table(s, k)
    rng = np.random.default_rng(seed)
    start = max(k, 20)
    last = s.C[-1]
    out = []
    for key, name in LEVELS.items():
        price = table[key][s.n]
        if not np.isfinite(price):
            continue
        out.append({"key": key, "name": name, "price": float(price),
                    "away": float(price / last - 1), **test_level(s, table[key], start, rng)})
    for row in out:
        if row["p"] is None:
            row["verdict"] = "few"
        else:
            row["verdict"] = "better" if row["p"] <= BAR else "chance"
    return sorted(out, key=lambda r: -r["price"])


# ------------------------------------------------------------------- ranges
def ewma_vol(close: np.ndarray) -> np.ndarray:
    """Volatility expected for each day from the days before it. Index len(close) is the next day."""
    r = np.diff(np.log(close))
    var = np.full(len(close) + 1, np.nan)
    var[21] = float(np.mean(r[:20] ** 2))
    for t in range(22, len(close) + 1):
        var[t] = EWMA * var[t - 1] + (1 - EWMA) * r[t - 2] ** 2
    return np.sqrt(var)


def reach(up: np.ndarray, down: np.ndarray, q: float) -> tuple[float, float]:
    """How far above and below to go so that a share `q` of the past stayed inside BOTH sides. Taking the
    q quantile of each side alone would hold both at once far less often than q."""
    n = len(up)
    rank_up = np.searchsorted(np.sort(up), up, side="right") / n
    rank_down = np.searchsorted(np.sort(down), down, side="right") / n
    level = float(np.quantile(np.maximum(rank_up, rank_down), q, method="higher"))
    return float(np.quantile(up, level, method="higher")), float(np.quantile(down, level, method="higher"))


def _covered(up: np.ndarray, down: np.ndarray, q: float, warm: int) -> dict:
    """Walk forward: how often the next one stayed inside the bounds worked out from those before it."""
    hits = []
    for i in range(warm, len(up)):
        u, d = reach(up[:i], down[:i], q)
        hits.append(up[i] <= u and down[i] <= d)
    return {"inside": int(sum(hits)), "of": len(hits)}


def ranges(s: Sessions) -> dict:
    vol = ewma_vol(s.C)
    out = {}
    for name, span, warm in (("day", 1, 100), ("week", 5, 20)):
        # Windows do not overlap, so each is a separate observation. They end on the last session.
        starts = np.arange(s.n - span, 21, -span)[::-1]
        scale = vol[starts] * math.sqrt(span)
        base = s.C[starts - 1]
        up = np.array([s.H[i:i + span].max() for i in starts]) / base - 1
        down = 1 - np.array([s.L[i:i + span].min() for i in starts]) / base
        width = up + down
        good = np.isfinite(scale) & (scale > 0)
        starts, scale, up, down, width = (x[good] for x in (starts, scale, up, down, width))
        now = float(vol[s.n] * math.sqrt(span))
        biggest = int(width.argmax())
        rows = []
        for q, label in ((0.5, "Half the time"), (0.8, "4 in 5"), (0.95, "19 in 20")):
            u, d = (x * now for x in reach(up / scale, down / scale, q))
            rows.append({"q": q, "label": label, "width": float(np.quantile(width / scale, q) * now),
                         "high": float(s.C[-1] * (1 + u)), "low": float(s.C[-1] * (1 - d)), "up": u, "down": d,
                         "checked": _covered(up / scale, down / scale, q, warm) if len(up) > warm else None})
        out[name] = {"n": int(len(width)), "first": s.dates[starts[0]], "last": s.dates[-1], "rows": rows,
                     "largest": {"width": float(width[biggest]), "from": s.dates[starts[biggest]]}}
    out["vol_next"] = float(vol[s.n])
    out["vol_usual"] = float(np.nanmedian(vol))
    return out


# ------------------------------------------------------------ probabilities
def _share(hits: np.ndarray, of: np.ndarray) -> dict:
    n = int(of.sum())
    k = int((hits & of).sum())
    lo, hi = wilson(k / n, n) if n else (None, None)
    return {"k": k, "n": n, "p": k / n if n else None, "low": lo, "high": hi}


def probabilities(s: Sessions, crypto: bool) -> dict:
    O, H, L, C = s.O, s.H, s.L, s.C
    where = (C - L) / np.where(H > L, H - L, 1)
    third = np.clip((where * 3).astype(int), 0, 2)
    t = np.arange(20, s.n)
    every = np.ones(len(t), dtype=bool)
    like = third[t - 1] == third[-1]
    body = np.abs(C - O)[t] / np.where(H > L, H - L, 1)[t]
    gap = (O[t] - C[t - 1]) / C[t - 1]
    big = np.abs(gap) >= 0.2 * s.usual[t]
    filled = np.where(gap > 0, L[t] <= C[t - 1], H[t] >= C[t - 1])
    rows = [
        ("Goes above the last session's high", H[t] > H[t - 1], every, like),
        ("Goes below the last session's low", L[t] < L[t - 1], every, like),
        ("Stays inside the last session's range", (H[t] <= H[t - 1]) & (L[t] >= L[t - 1]), every, like),
        ("Breaks both sides", (H[t] > H[t - 1]) & (L[t] < L[t - 1]), every, like),
        ("Closes above the last close", C[t] > C[t - 1], every, like),
        ("One way day: close far from open", body >= 0.6, every, like),
        ("Back and forth day: close near open", body <= 0.25, every, like),
    ]
    if not crypto:      # crypto trades all night, so it has no opening gap
        rows += [("Opens with a gap", big, every, like),
                 ("A gap, once there, closes the same day", filled, big, like & big)]
    day = [{"name": name, "all": _share(hits, of), "like": _share(hits, sub)} for name, hits, of, sub in rows]

    starts = np.arange(s.n - 5, 4, -5)[::-1]
    one = np.ones(len(starts), dtype=bool)
    above = np.array([H[i:i + 5].max() > H[i - 5:i].max() for i in starts])
    below = np.array([L[i:i + 5].min() < L[i - 5:i].min() for i in starts])
    week = [{"name": name, "all": _share(hits, one)} for name, hits in (
        ("Goes above the last 5 sessions' high", above),
        ("Goes below the last 5 sessions' low", below),
        ("Stays inside the last 5 sessions' range", ~above & ~below))]
    return {"day": day, "week": week, "close_at": ("bottom", "middle", "top")[int(third[-1])]}


def outlook(s: Sessions, k: int, crypto: bool, step: int, vix: np.ndarray | None = None) -> dict:
    shown = s.rows[-k:]
    r = np.concatenate(shown)
    bars = [{"at": int(s.ts[i] // 1000), "open": float(s.o5[i]), "high": float(s.h5[i]), "low": float(s.l5[i]), "close": float(s.c5[i])} for i in r]
    per_year = 365 if crypto else 252
    var, gap = nextday.day_variance(s)
    implied = None if vix is None else (vix / 100) ** 2 / 252
    forecast, sigma = nextday.volatility(s, var, implied, per_year)
    return {
        "first": s.dates[0], "last": s.dates[-1], "sessions": s.n, "left_out": s.dropped, "days": k,
        "close": float(s.C[-1]), "by_volume": s.by_volume, "bars": bars,
        "forecast": forecast, "reach": nextday.reach_levels(s, sigma), "implied": nextday.implied_read(s, vix),
        "window": nextday.window_read(s, var, k, per_year),
        # Crypto never closes, so it has no opening gap and no last half hour.
        "momentum": [] if crypto else nextday.intraday_momentum(s, step),
        "gaps": [] if crypto else nextday.gap_study(s, gap, sigma),
        "levels": levels(s, k), "ranges": ranges(s), "probabilities": probabilities(s, crypto),
        "barrier_share": BARRIER, "kinds_tested": len(LEVELS),
    }


def india_vix(market: str, symbol: str, s: Sessions, recent: Bars | None = None) -> np.ndarray | None:
    """India VIX at the close of each session, for the Nifty 50 only, when its bars are stored."""
    if (market, symbol) != ("nse", "NIFTY"):
        return None
    start = datetime.combine(date.fromisoformat(s.dates[0]), datetime.min.time(), timezone.utc)
    end = datetime.combine(date.fromisoformat(s.dates[-1]) + timedelta(days=1), datetime.min.time(), timezone.utc)
    table = Lake.from_env().read_bars("nse", "INDIAVIX", "1m", start.isoformat(), end.isoformat(), hours=HOURS["nse"])
    table = topped(table, recent, end.date())
    if not table.num_rows:
        return None
    closes = {str(d): c for d, c in zip(table["session_date"].to_pylist(), table["close"].to_pylist()) if c and c > 0}
    out = np.full(s.n + 1, np.nan)
    out[:s.n] = [closes.get(d, np.nan) for d in s.dates]
    return out


def vix_and_closes(before: date) -> tuple[list[str], np.ndarray, np.ndarray]:
    """Every stored Nifty session before `before`: its date, its close and India VIX's close (nan where missing)."""
    lake = Lake.from_env()
    end = datetime.combine(before, datetime.min.time(), timezone.utc)
    nifty, vix = (
        lake.resample_bars("nse", symbol, "1m", 1440, None, end.isoformat(), HOURS["nse"])
        for symbol in ("NIFTY", "INDIAVIX")
    )
    if not nifty.num_rows or not vix.num_rows:
        raise ValueError("Nifty and India VIX both need to be in the stored data.")
    at = {d: c for d, c in zip(vix["session_date"].to_pylist(), vix["close"].to_pylist())}
    rows = sorted((d, c) for d, c in zip(nifty["session_date"].to_pylist(), nifty["close"].to_pylist()) if d < before and c and c > 0)
    return [str(d) for d, _ in rows], np.array([c for _, c in rows]), np.array([at.get(d) or np.nan for d, _ in rows], dtype=float)


# --------------------------------------------------------------- Monte Carlo
METHODS = {
    "normal": "Bell curve",
    "bootstrap": "Past days, shuffled",
    "block": "Past weeks, in blocks",
    "garch": "GARCH, with past shocks",
}
BLOCK = 5


def block_index(n: int, paths: int, steps: int, block: int, rng: np.random.Generator) -> np.ndarray:
    """Runs of `block` neighbouring positions, so clusters of calm and storm stay together."""
    block = max(1, min(block, n))
    starts = rng.integers(0, n - block + 1, size=(paths, math.ceil(steps / block)))
    return (starts[:, :, None] + np.arange(block)).reshape(paths, -1)[:, :steps]


def simulate_returns(method: str, r: np.ndarray, horizon: int, paths: int, rng: np.random.Generator,
                     fit: dict | None = None) -> np.ndarray:
    """(paths x horizon) daily log returns. Past drift is removed: it is too noisy to carry forward."""
    x = r - r.mean()
    if method == "normal":
        return rng.standard_normal((paths, horizon)) * x[-250:].std(ddof=1)
    if method == "bootstrap":
        return x[rng.integers(0, len(x), size=(paths, horizon))]
    if method == "block":
        return x[block_index(len(x), paths, horizon, BLOCK, rng)]
    fit = fit or fit_garch(np.exp(np.r_[0, np.cumsum(r)]))
    h = np.empty(len(x))
    h[0] = x.var()
    for i in range(1, len(x)):
        h[i] = fit["omega"] + fit["alpha"] * x[i - 1] ** 2 + fit["beta"] * h[i - 1]
    shocks = x / np.sqrt(h)
    var = np.full(paths, fit["next_var"])
    out = np.empty((paths, horizon))
    for k in range(horizon):
        out[:, k] = np.sqrt(var) * shocks[rng.integers(0, len(shocks), size=paths)]
        var = fit["omega"] + fit["alpha"] * out[:, k] ** 2 + fit["beta"] * var
    return out


SHOWN, STEPS = 150, 40       # paths sent to be drawn, and price steps in the picture of all of them


def _short(v: np.ndarray) -> list:
    """Six figures are enough to draw with, and keep the answer small."""
    return np.vectorize(lambda x: float(f"{x:.6g}"), otypes=[float])(v).tolist()


def price_monte_carlo(close: np.ndarray, horizon: int, paths: int = 10_000, seed: int = 7, origins: int = 40) -> dict:
    """Four ways of drawing the next `horizon` closes, each checked on past starting days."""
    r = np.diff(np.log(close))
    if len(r) < 100:
        raise ValueError(f"Monte Carlo needs at least 101 daily closes and found {len(close)}.")
    # GARCH needs a long history. Without it the other three are still drawn and checked.
    methods = {k: v for k, v in METHODS.items() if k != "garch" or len(r) >= MIN_GARCH_RETURNS}
    warm = MIN_GARCH_RETURNS if "garch" in methods else 100
    rng = np.random.default_rng(seed)
    last = float(close[-1])
    # Past starting days, far enough apart that their outcomes do not overlap.
    starts = list(range(len(r) - horizon, warm - 1, -horizon))[:origins][::-1]
    out = []
    # One set of price steps for every method and day, so the drawings can be compared. The far tails go in the end steps.
    reach = 3.2 * float(r.std()) * math.sqrt(horizon)
    edges = last * np.exp(np.linspace(-reach, reach, STEPS + 1))
    for key, name in methods.items():
        paths_ = last * np.exp(np.cumsum(simulate_returns(key, r, horizon, paths, rng), axis=1))
        q = np.percentile(paths_, [5, 25, 50, 75, 95], axis=0)
        end = paths_[:, -1]
        inside = 0
        for t in starts:
            past = r[:t]
            sim = simulate_returns(key, past, horizon, 2000, rng).sum(axis=1)
            actual = float(r[t:t + horizon].sum())
            lo, hi = np.percentile(sim, [10, 90])
            inside += bool(lo <= actual <= hi)
        out.append({
            "key": key, "name": name,
            "bands": {p: [last] + q[i].tolist() for i, p in enumerate(("p5", "p25", "p50", "p75", "p95"))},
            "sample": _short(paths_[:SHOWN]), "density": np.array([np.histogram(np.clip(d, edges[0], edges[-1]), bins=edges)[0] for d in paths_.T]).tolist(),
            "quantiles": {k: _short(np.percentile(v, np.arange(0, 101))) for k, v in (("end", end), ("high", paths_.max(axis=1)), ("low", paths_.min(axis=1)))},
            "end": {"p5": float(np.percentile(end, 5)), "p50": float(np.percentile(end, 50)), "p95": float(np.percentile(end, 95))},
            "highest": float(np.percentile(paths_.max(axis=1), 95)), "lowest": float(np.percentile(paths_.min(axis=1), 5)),
            "checked": {"inside": inside, "of": len(starts)},
        })
    return {"close": last, "horizon": horizon, "paths": paths, "returns": int(len(r)), "methods": out,
            "edges": _short(edges), "history": _short(close[-60:]),
            "garch_needs": None if "garch" in methods else MIN_GARCH_RETURNS}


TRADE_METHODS = {
    "reshuffle": "Same trades, new order",
    "bootstrap": "Trades drawn again",
    "block": "Drawn in runs of 5",
    "skip": "1 trade in 10 missed",
}


def trade_monte_carlo(pnl: np.ndarray, capital: float, runs: int = 2000, seed: int = 7) -> dict:
    """Four resamplings of one trade list. It shows how far luck and order could move the result.
    It cannot show whether the trades had an edge in the first place."""
    n = len(pnl)
    if n < 10:
        raise ValueError(f"Monte Carlo needs at least 10 trades and this list has {n}.")
    runs = max(200, min(runs, 4_000_000 // n))
    rng = np.random.default_rng(seed)
    at = np.unique(np.linspace(0, n, min(n, 100) + 1).round().astype(int))

    def summary(paths: np.ndarray) -> dict:
        equity = np.concatenate([np.full((len(paths), 1), capital), capital + np.cumsum(paths, axis=1)], axis=1)
        peak = np.maximum.accumulate(equity, axis=1)
        dd = ((peak - equity) / peak).max(axis=1) * 100
        ret = (equity[:, -1] / capital - 1) * 100
        q = np.percentile(equity[:, at], [5, 50, 95], axis=0)
        return {"return_pct": {p: float(np.percentile(ret, v)) for p, v in (("p5", 5), ("p50", 50), ("p95", 95))},
                "drawdown_pct": {p: float(np.percentile(dd, v)) for p, v in (("p50", 50), ("p95", 95), ("p99", 99))},
                "chance_of_loss": float((ret < 0).mean()),
                "bands": {p: q[i].tolist() for i, p in enumerate(("p5", "p50", "p95"))}}

    draws = {
        "reshuffle": lambda: pnl[np.argsort(rng.random((runs, n)), axis=1)],
        "bootstrap": lambda: pnl[rng.integers(0, n, size=(runs, n))],
        "block": lambda: pnl[block_index(n, runs, n, BLOCK, rng)],
        "skip": lambda: np.where(rng.random((runs, n)) < 0.1, 0.0, pnl),
    }
    actual = summary(pnl[None, :])
    return {"trades": n, "runs": runs, "at": at.tolist(),
            "actual": {"return_pct": actual["return_pct"]["p50"], "drawdown_pct": actual["drawdown_pct"]["p50"], "equity": actual["bands"]["p50"]},
            "methods": [{"key": key, "name": name, **summary(draws[key]())} for key, name in TRADE_METHODS.items()]}


# ----------------------------------------------------------------- endpoints
class OutlookIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64, pattern=r"^[A-Z0-9._-]+$")
    before: date
    days: int = Field(5, ge=1, le=63)
    recent: Bars | None = Field(None, max_length=MOST)      # finished sessions the store may lack, see recent.py
    recent_vix: Bars | None = Field(None, max_length=MOST)


class VixIn(Strict):
    market: Literal["nse"]
    symbol: Literal["NIFTY"]
    before: date
    horizon: int = Field(implied_realized.HORIZON, ge=implied_realized.HORIZON, le=implied_realized.HORIZON)


class PriceMonteCarloIn(Strict):
    market: str = Field(min_length=1, max_length=64)
    symbol: str = Field(min_length=1, max_length=64, pattern=r"^[A-Z0-9._-]+$")
    before: date
    horizon: int = Field(5, ge=1, le=60)
    recent: Bars | None = Field(None, max_length=MOST)


class TradeMonteCarloIn(Strict):
    pnl: list[float] = Field(min_length=1, max_length=20_000)
    capital: float = Field(gt=0)
    runs: int = Field(2000, ge=200, le=5000)


def _known(market: str) -> None:
    if market not in ON_DEMAND and market not in HOURS and market not in US_CASH and market not in US_FUTURES:
        raise ValueError("This market is not one the outlook reads.")


@app.post("/markets/outlook")
def markets_outlook(body: OutlookIn):
    try:
        _known(body.market)
        s, step = load(body.market, body.symbol, body.before, body.recent)
        vix = india_vix(body.market, body.symbol, s, body.recent_vix)
        return outlook(s, body.days, body.market in ON_DEMAND, step, vix) | {"bar_minutes": step}
    except (ValueError, OverflowError) as err:
        raise HTTPException(422, str(err))


@app.post("/markets/vix")
def markets_vix(body: VixIn):
    try:
        return implied_realized.compare(*vix_and_closes(body.before), body.horizon)
    except ValueError as err:
        raise HTTPException(422, str(err))


@app.post("/markets/montecarlo")
def markets_montecarlo(body: PriceMonteCarloIn):
    try:
        _known(body.market)
        s, _ = load(body.market, body.symbol, body.before, body.recent)
        return price_monte_carlo(s.C, body.horizon) | {"first": s.dates[0], "last": s.dates[-1]}
    except (ValueError, OverflowError) as err:
        raise HTTPException(422, str(err))


@app.post("/research/trade-monte-carlo")
def research_trade_monte_carlo(body: TradeMonteCarloIn):
    try:
        pnl = np.asarray(body.pnl, dtype=float)
        if not np.isfinite(pnl).all():
            raise ValueError("Every trade result must be a number.")
        return trade_monte_carlo(pnl, body.capital, body.runs)
    except ValueError as err:
        raise HTTPException(422, str(err))
