"""Eight ideas from the user's reels, tested to rules approved on 2026-12-24 before any of them saw real data.

Data     Stored 1 minute spot NIFTY and BANKNIFTY, 09:15 to 15:30, 2020-01-01 to 2024-11-14. Newer days are read
         only by test 6 (10 Jul 2025 to 31 Mar 2026; the 9:15 model is the one frozen before the lock).
Signals  Only closed minutes; entry at the next minute's open. Anything fitted uses earlier days only.
Costs    Index trades: 0.0594% of the price a round trip (the site's Nifty futures charges) plus 1 point a fill.
Luck     Whole days are resampled (whole weeks in tests 6 and 7). Chances are corrected for all tries with
         Holm's method; a try passes at 5% or less. Trade tries must also make money, and in 4 of 5 years
         (3 of 4 where the first year is used up for fitting).
Tries    59. The approved table said 55: test 1 has two methods (formula and past days table), so it is 8 tries,
         not 4. Counting them all only makes the bar higher.
Passers  Tests 1 to 5 and 8 are run again, unchanged, on SENSEX from 2023.

The minute a time stands for: minute 0 is 09:15, minute 345 is 15:00. Run: python -m engine.reel_study OUTPUT.json
"""
from __future__ import annotations

import json
import math
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from . import day_study as ds
from . import straddle_study as ss
from .groww_history import INSTRUMENTS_URL, _instrument_rows, lake_name
from .lake import _EXPIRY_KEY, _PART_KEY, Lake
from .nextday import har_forecast, qlike
from .options import _nelder_mead
from .universe import _get
from .vol_study import level_matched

START, END = "2020-01-01", "2024-11-15"                      # END is not included
OPTION_FIRST, OPTION_LAST = date(2025, 7, 10), date(2026, 3, 31)
HOURS = "09:15-15:30 Asia/Kolkata"
MINUTES, LEAST_MINUTES = 375, 350
COST_SHARE, SLIP_POINTS = 990 / 1_666_900, 1.0
TRIES, LEVEL, REPS = 59, 0.05, 20_000
INDICES = (("nse", "NIFTY"), ("nse", "BANKNIFTY"))
CROSS = ("bse", "SENSEX")


# ------------------------------------------------------------------ data
@dataclass
class Days:
    dates: list
    o: np.ndarray            # days x 375; a minute with no bar is flat at the last price
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    v: np.ndarray

    @property
    def n(self) -> int:
        return len(self.dates)

    @property
    def years(self) -> np.ndarray:
        return np.array([d.year for d in self.dates])

    def take(self, keep) -> "Days":
        return Days([d for d, k in zip(self.dates, keep) if k], *(x[keep] for x in (self.o, self.h, self.l, self.c, self.v)))


def to_days(t: pa.Table, least: int = LEAST_MINUTES) -> Days:
    days = t["session_date"].to_pylist()
    _, minute = ss.minute_of_day(t["ts"])
    cols = {k: np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)
            for k in ("open", "high", "low", "close", "volume")}
    cut = [0] + [i for i in range(1, len(days)) if days[i] != days[i - 1]] + [len(days)]
    dates, out = [], {k: [] for k in cols}
    for a, z in zip(cut[:-1], cut[1:]):
        inside = np.flatnonzero((minute[a:z] >= 0) & (minute[a:z] < MINUTES)) + a
        at = minute[inside]
        if len(at) < least or at[0] != 0:
            continue
        have = np.zeros(MINUTES, bool)
        have[at] = True
        last_seen = np.maximum.accumulate(np.where(have, np.arange(MINUTES), 0))
        close = np.empty(MINUTES)
        close[at] = cols["close"][inside]
        close = close[last_seen]
        for k in cols:
            x = close.copy() if k != "volume" else np.zeros(MINUTES)
            x[at] = cols[k][inside]
            out[k].append(x)
        dates.append(days[a])
    shape = lambda k: np.array(out[k]) if dates else np.empty((0, MINUTES))
    return Days(dates, *(shape(k) for k in ("open", "high", "low", "close", "volume")))


def read(lake: Lake, market: str, symbol: str, start: str = START, end: str = END) -> pa.Table:
    return lake.read_bars(market, symbol, "1m", start, end, hours=HOURS)


def forecast_variance(t: pa.Table, vix: dict) -> dict:
    """The 9:15 model's variance for each day's session, fitted on earlier days only."""
    d = ds.to_days(t)
    s = ds.shape(d)
    v = np.array([vix.get(x, math.nan) for x in d.dates])
    return dict(zip(d.dates, ds.morning(d, s, v)["model"]))


def past_profile(d: Days) -> np.ndarray:
    """days x 375: each minute's usual share of a day's variance, from earlier days only."""
    moves = np.diff(np.log(np.column_stack([d.o[:, 0], d.c])), axis=1) ** 2
    share = moves / np.maximum(moves.sum(axis=1, keepdims=True), 1e-18)
    total = np.cumsum(share, axis=0) - share
    return total / np.maximum(np.arange(d.n), 1)[:, None]


# ------------------------------------------------------------------ luck
def chance(values: np.ndarray, reps: int = REPS, seed: int = 7) -> float:
    """One sided chance of a mean this high if the true mean were zero, resampling whole units."""
    x = np.asarray(values, dtype=float)
    x = x[np.isfinite(x)]
    if len(x) < 20 or x.std() == 0:
        return 1.0
    seen, rng, centred, hits, left = x.mean(), np.random.default_rng(seed), x - x.mean(), 0, reps
    while left:
        k = min(left, 1000)
        hits += int((centred[rng.integers(0, len(x), (k, len(x)))].mean(axis=1) >= seen).sum())
        left -= k
    return (hits + 1) / (reps + 1)


def holm(ps: list[float], tries: int = TRIES) -> list[float]:
    out, worst = [1.0] * len(ps), 0.0
    for rank, i in enumerate(np.argsort(ps)):
        worst = max(worst, min(1.0, ps[i] * (tries - rank)))
        out[i] = worst
    return out


def net(side: int, entry: float, exit_: float) -> float:
    """A trade's return after charges and a point of slippage on each fill."""
    return (side * (exit_ - entry) - COST_SHARE * entry - 2 * SLIP_POINTS) / entry


def trade_report(name: str, dates: list, trades: list, scored: list[int], need: int) -> dict:
    """trades: (day index, net return). scored: the years the try is judged on."""
    days = [i for i, d in enumerate(dates) if d.year in scored]
    daily = np.zeros(len(dates))
    for i, r in trades:
        daily[i] += r
    x, r = daily[days], np.array([r for i, r in trades if dates[i].year in scored])
    curve = np.cumsum(x)
    years = {y: float(daily[[i for i, d in enumerate(dates) if d.year == y]].sum()) for y in scored}
    good = sum(v > 0 for v in years.values())
    wins, losses = r[r > 0].sum(), -r[r < 0].sum()
    return {"name": name, "p": chance(x), "ok": bool(r.sum() > 0 and good >= need),
            "Total Trades": int(len(r)), "Win Rate %": round(float((r > 0).mean() * 100), 1) if len(r) else 0.0,
            "Profit Factor": round(float(wins / losses), 2) if losses > 0 else None,
            "Sharpe Ratio": round(float(x.mean() / x.std() * math.sqrt(252)), 2) if len(x) and x.std() > 0 else 0.0,
            "Return %": round(float(x.sum() * 100), 2),
            "Max Drawdown %": round(float((np.maximum.accumulate(np.r_[0, curve]) - np.r_[0, curve]).max() * 100), 2),
            "Trades per Day": round(len(r) / max(len(days), 1), 2), "Years up": f"{good} of {len(scored)}"}


def score_report(name: str, gain: np.ndarray, ok: bool = True, **extra) -> dict:
    """gain: per day (or week) how much better than the rival; above zero is better."""
    g = np.asarray(gain, dtype=float)
    g = g[np.isfinite(g)]
    return {"name": name, "p": chance(g), "ok": bool(ok and len(g) and g.mean() > 0),
            "Days": int(len(g)), "Better than rival by": float(g.mean()) if len(g) else 0.0} | extra


# ------------------------------------------------------------------ 1. chance of touching a level
TOUCH_TIMES, TOUCH_K = (5, 45, 105, 165, 225, 285), (0.5, 1.0, 1.5)
HORIZONS = {"within 60 minutes": 60, "by 15:30": MINUTES}
_phi = lambda z: 0.5 * (1 + math.erf(z / math.sqrt(2)))


def touch_scaled(d: Days, v: np.ndarray, profile: np.ndarray, span: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """From each of TOUCH_TIMES, over `span` minutes: how far price went up and down, that day's expected move then
    (v: its 09:15 variance), and the first in units of the second. The first day has no past, so no expected move."""
    move = np.full((d.n, len(TOUCH_TIMES), 2), np.nan)
    sigma = np.full((d.n, len(TOUCH_TIMES)), np.nan)
    for j, m in enumerate(TOUCH_TIMES):
        z = min(m + span, MINUTES)
        move[:, j, 0] = np.log(d.h[:, m:z].max(axis=1) / d.o[:, m])
        move[:, j, 1] = np.log(d.o[:, m] / d.l[:, m:z].min(axis=1))
        sigma[:, j] = np.sqrt(v * profile[:, m:z].sum(axis=1))
    sigma[0] = np.nan
    return move, sigma, move / sigma[:, :, None]


def touch(d: Days, var: dict, symbol: str) -> list[dict]:
    profile = past_profile(d)
    v = np.array([var.get(x, math.nan) for x in d.dates])
    known = np.isfinite(v)
    out = []
    for label, span in HORIZONS.items():
        move, sigma, scaled = touch_scaled(d, v, profile, span)
        brier = {k: np.full(d.n, np.nan) for k in ("formula", "past days", "rival")}
        seen = {"formula": [], "past days": []}
        for t in range(d.n):
            if d.dates[t].year < 2021 or not known[t]:
                continue
            past = np.flatnonzero(np.isfinite(sigma[:t, 0]))
            if len(past) < 100:
                continue
            total = dict.fromkeys(brier, 0.0)
            for j in range(len(TOUCH_TIMES)):
                for side in (0, 1):
                    for k in TOUCH_K:
                        level = k * sigma[t, j]
                        hit = float(move[t, j, side] >= level)
                        odds = {"formula": 2 * (1 - _phi(k)),
                                "past days": float((scaled[past, j, side] >= k).mean()),
                                "rival": float((move[:t, j, side] >= level).mean())}
                        for name, p in odds.items():
                            total[name] += (p - hit) ** 2
                            if name in seen:
                                seen[name].append((p, hit))
            for name in brier:
                brier[name][t] = total[name] / (len(TOUCH_TIMES) * 2 * len(TOUCH_K))
        for name in ("formula", "past days"):
            pairs = np.array(seen[name]) if seen[name] else np.empty((0, 2))
            worst = 0.0
            if len(pairs):
                band = np.minimum((pairs[:, 0] * 10).astype(int), 9)
                for b in np.unique(band):
                    at = band == b
                    if at.sum() >= 100:
                        worst = max(worst, abs(float(pairs[at, 0].mean() - pairs[at, 1].mean())))
            out.append(score_report(f"Touch, {symbol}, {label}, {name}", brier["rival"] - brier[name],
                                    ok=worst <= 0.05, **{"Worst band miss, points": round(worst * 100, 1)}))
    return out


# ------------------------------------------------------------------ 2. Markov chain
def _third(x: np.ndarray, window: int = 60) -> np.ndarray:
    """Which third of the previous `window` values each value falls in: 0, 1 or 2; -1 without history."""
    out = np.full(len(x), -1)
    for t in range(window, len(x)):
        past = x[t - window:t]
        past = past[np.isfinite(past)]
        if len(past) >= window // 2 and np.isfinite(x[t]):
            rank = float((past < x[t]).mean())
            out[t] = 0 if rank < 1 / 3 else 2 if rank > 2 / 3 else 1
    return out


def markov_day(d: Days, variance: np.ndarray, symbol: str) -> dict:
    """variance: each day's measured variance, gap included, which the HAR forecast is made from."""
    state = _third((d.h.max(axis=1) - d.l.min(axis=1)) / d.o[:, 0])
    har = _third(har_forecast(variance)[:d.n])
    model, rival = np.ones((3, 3, 3)), np.ones((3, 3))
    gain = np.full(d.n, np.nan)
    for t in range(2, d.n):
        a, b, now, bucket = state[t - 2], state[t - 1], state[t], har[t]
        if min(a, b, now, bucket) < 0:
            continue
        if d.dates[t].year >= 2021:
            gain[t] = math.log(model[a, b, now] / model[a, b].sum()) - math.log(rival[bucket, now] / rival[bucket].sum())
        model[a, b, now] += 1
        rival[bucket, now] += 1
    return score_report(f"Markov, {symbol}, calm, normal or wild day", gain)


def markov_blocks(d: Days, symbol: str) -> dict:
    starts = list(range(0, 360, 30))
    r = np.column_stack([d.c[:, m + 29] / d.o[:, m] - 1 for m in starts])
    state = np.full(r.shape, -1)                                  # 0 down, 1 flat, 2 up
    for t in range(60, d.n):
        thr = np.quantile(np.abs(r[t - 60:t]), 1 / 3, axis=0)
        state[t] = np.where(r[t] > thr, 2, np.where(r[t] < -thr, 0, 1))
    model, usual = np.ones((3, 3, 3)), np.ones((12, 3))
    gain, trades = np.full(d.n, np.nan), []
    for t in range(60, d.n):
        total = 0.0
        if d.dates[t].year >= 2021:
            for b in range(2, 12):
                row = model[state[t, b - 2], state[t, b - 1]]
                p = row / row.sum()
                now = state[t, b]
                total += math.log(p[now]) - math.log(usual[b, now] / usual[b].sum())
                side = 1 if p[2] >= 0.5 else -1 if p[0] >= 0.5 else 0
                if side:
                    trades.append((t, net(side, d.o[t, starts[b]], d.o[t, starts[b] + 30])))
            gain[t] = total
        for b in range(2, 12):
            model[state[t, b - 2], state[t, b - 1], state[t, b]] += 1
        usual[np.arange(12), state[t]] += 1
    money = trade_report("", d.dates, trades, [2021, 2022, 2023, 2024], 3)
    name = f"Markov, {symbol}, next 30 minutes up, flat or down"
    return score_report(name, gain, ok=money.pop("ok"), **{k: v for k, v in money.items() if k not in ("name", "p")})


# ------------------------------------------------------------------ 3. forced trading times
def expiry_days(dates: list, symbol: str) -> set:
    """Weekly expiry days: NIFTY Thursday; BANKNIFTY Thursday, then Wednesday from 4 Sep 2023 (monthly stayed on
    the last Thursday until March 2024); SENSEX Friday. A holiday moves it to the trading day before."""
    traded = set(dates)
    out, day = set(), min(dates) - timedelta(days=min(dates).weekday())
    while day <= max(dates):
        thursday = day + timedelta(days=3)
        if symbol == "NIFTY":
            want = thursday
        elif symbol == "SENSEX":
            want = day + timedelta(days=4)
        elif thursday < date(2023, 9, 4):
            want = thursday
        elif thursday < date(2024, 3, 1) and (thursday + timedelta(days=7)).month != thursday.month:
            want = thursday
        else:
            want = day + timedelta(days=2)
        while want >= day:
            if want in traded:
                out.add(want)
                break
            want -= timedelta(days=1)
        day += timedelta(days=7)
    return out


def forced(d: Days, var: dict, symbol: str, scored: list[int], need: int) -> list[dict]:
    profile = past_profile(d)
    expiry = expiry_days(d.dates, symbol)
    month_end = {a for a, b in zip(d.dates, d.dates[1:]) if a.month != b.month}
    windows = {"expiry day, 15:00 to 15:29": [], "move over expected, 15:00 to 15:20": [], "month end, 15:00 to 15:29": []}
    for t, day in enumerate(d.dates):
        move = d.c[t, 344] - d.o[t, 0]
        side = int(np.sign(move))
        if not side:
            continue
        if day in expiry:
            windows["expiry day, 15:00 to 15:29"].append((t, side, d.o[t, 345], d.c[t, 374]))
        v = var.get(day, math.nan)
        if t and np.isfinite(v) and abs(math.log(d.c[t, 344] / d.o[t, 0])) > math.sqrt(v * profile[t, :345].sum()):
            windows["move over expected, 15:00 to 15:20"].append((t, side, d.o[t, 345], d.o[t, 365]))
        if day in month_end:
            windows["month end, 15:00 to 15:29"].append((t, side, d.o[t, 345], d.c[t, 374]))
    return [trade_report(f"Forced hour, {symbol}, {label}, {how} the day's move", d.dates,
                         [(t, net(side * turn, a, b)) for t, side, a, b in rows], scored, need)
            for label, rows in windows.items() for how, turn in (("follow", 1), ("fade", -1))]


# ------------------------------------------------------------------ 4. opening gap
def gaps(d: Days, symbol: str, scored: list[int], need: int) -> list[dict]:
    gap = np.r_[np.nan, d.o[1:, 0] / d.c[:-1, -1] - 1] * 100
    out = []
    for lo, hi, size in ((0.25, 0.5, "0.25 to 0.5%"), (0.5, 1.0, "0.5 to 1%"), (1.0, math.inf, "over 1%")):
        for sign, way in ((1, "up"), (-1, "down")):
            days = np.flatnonzero((gap * sign >= lo) & (gap * sign < hi))
            for how, turn in (("follow", 1), ("fade", -1)):
                out.append(trade_report(f"Gap, {symbol}, {way} {size}, {how}, 9:20 to 15:15", d.dates,
                                        [(t, net(sign * turn, d.o[t, 5], d.o[t, 360])) for t in days], scored, need))
    return out


def overnight_share(d: Days) -> float:
    """The share of all price movement (squared) that happens between the close and the next open."""
    night = np.log(d.o[1:, 0] / d.c[:-1, -1]) ** 2
    day = (np.diff(np.log(np.column_stack([d.o[1:, 0], d.c[1:]])), axis=1) ** 2).sum(axis=1)
    return float(night.sum() / (night.sum() + day.sum()))


# ------------------------------------------------------------------ 5. pull back to VWAP
def near_future(lake: Lake, market: str, symbol: str, start: str = START, end: str = END) -> Days:
    """Each day's bars from the nearest future that had not expired."""
    names = sorted({m["symbol"] for k, _ in lake.store.list("bars/")
                    if (m := _PART_KEY.match(k)) and m["market"] == market and m["symbol"].startswith(f"{symbol}_FUT_")})
    picked: dict = {}
    for name in names:                                            # nearest expiry first
        expiry = date.fromisoformat(name.rsplit("_", 1)[1])
        if expiry < date.fromisoformat(start):
            continue
        d = to_days(read(lake, market, name, start, end), least=300)
        for i, day in enumerate(d.dates):
            if day <= expiry and day not in picked:
                picked[day] = [x[i] for x in (d.o, d.h, d.l, d.c, d.v)]
        if expiry > date.fromisoformat(end) + timedelta(days=40):
            break
    dates = sorted(picked)
    return Days(dates, *(np.array([picked[x][k] for x in dates]) if dates else np.empty((0, MINUTES)) for k in range(5)))


def vwap_trades(d: Days, k: float) -> list:
    typical = (d.h + d.l + d.c) / 3
    volume = np.cumsum(d.v, axis=1)
    vwap = np.where(volume > 0, np.cumsum(typical * d.v, axis=1) / np.maximum(volume, 1e-9), d.c)
    g = d.c - vwap
    trades = []
    for t in range(20, d.n):
        past = g[t - 20:t]
        sigma = math.sqrt(float((past ** 2).mean()))
        before = past[:, :-1].ravel()
        phi = float(past[:, 1:].ravel() @ before / (before @ before)) if before @ before > 0 else 1.0
        half = math.log(0.5) / math.log(phi) if 0 < phi < 1 else (1.0 if phi <= 0 else MINUTES)
        m = 30
        while m <= 315 and sigma > 0:
            gap = g[t, m - 1]
            if not k * sigma <= abs(gap) < (k + 1.5) * sigma:     # past the stop there is no trade left to take
                m += 1
                continue
            side = -1 if gap > 0 else 1
            entry, leave = d.o[t, m], min(360, m + max(1, math.ceil(2 * half)))
            j = m
            while True:
                o, mean = d.o[t, j], vwap[t, j - 1]
                if j >= leave:
                    px = o
                    break
                if (o > mean) if side > 0 else (o < mean):           # opened past the average: filled at the open
                    px = o
                    break
                stop = mean - side * (k + 1.5) * sigma
                if (d.l[t, j] <= stop) if side > 0 else (d.h[t, j] >= stop):
                    px = min(o, stop) if side > 0 else max(o, stop)
                    break
                if (d.h[t, j] > mean) if side > 0 else (d.l[t, j] < mean):
                    px = mean
                    break
                j += 1
            trades.append((t, net(side, entry, px)))
            m = j + 1
    return trades


def pull_back(d: Days, symbol: str, scored: list[int], need: int) -> list[dict]:
    return [trade_report(f"VWAP pull back, {symbol} futures, {k} usual gaps", d.dates, vwap_trades(d, k), scored, need)
            for k in (1.5, 2.0, 2.5)]


# ------------------------------------------------------------------ 6. odds from option prices
def _price(leg: tuple, minute: int) -> float | None:
    minutes, opens, closes = leg
    i = int(np.searchsorted(minutes, minute))
    if i < len(minutes) and minutes[i] == minute and np.isfinite(opens[i]):
        return float(opens[i])
    if i and minute - minutes[i - 1] <= 5 and np.isfinite(closes[i - 1]):
        return float(closes[i - 1])
    return None


def chain_odds(chain: dict, level: float, right: str) -> float | None:
    """The chance of ending beyond `level`, read from the two strikes around it (Breeden and Litzenberger)."""
    strikes = sorted(s for s, r in chain if r == right)
    low = [s for s in strikes if s <= level]
    high = [s for s in strikes if s > level]
    if not low or not high or high[0] - low[-1] > 200:
        return None
    a, b = _price(chain[low[-1], right], 15), _price(chain[high[0], right], 15)
    if a is None or b is None:
        return None
    return float(np.clip(((a - b) if right == "C" else (b - a)) / (high[0] - low[-1]), 0, 1))


def option_odds(lake: Lake, vix: dict) -> dict:
    name = "Option prices against our forecast, chance of ending a move past expected at weekly expiry"
    bars = read(lake, "nse", "NIFTY", START, f"{OPTION_LAST + timedelta(days=1)}")
    d = to_days(bars)
    model = {day: f[0] for day, f in ss.forecasts(ds.to_days(bars), vix).items()}
    night = overnight_share(d.take(np.array([x < OPTION_FIRST for x in d.dates])))
    under = "options/market=nse/underlying=NIFTY/"
    expiries = sorted(date.fromisoformat(m["expiry"]) for k, _ in lake.store.list(under) if (m := _EXPIRY_KEY.match(k)))
    profile, at = past_profile(d), {x: i for i, x in enumerate(d.dates)}
    weeks: dict = {}
    held: dict = {}
    for i, today in enumerate(d.dates):
        expiry = next((e for e in expiries if e >= today), None)
        if not (OPTION_FIRST <= today <= OPTION_LAST) or expiry is None or expiry not in at or (expiry - today).days > 7:
            continue
        if expiry not in held:
            t = pq.read_table(pa.BufferReader(lake.store.get(f"{under}expiry={expiry}/data.parquet")))
            held = {expiry: ss.quotes(t)}
        chain = held[expiry].get((today - date(1970, 1, 1)).days, {})
        day_var = model.get(today, math.nan)
        if not chain or not np.isfinite(day_var):
            continue
        left = day_var * (1 - float(profile[i, :15].sum())) + (at[expiry] - i) * day_var / (1 - night)
        sd, spot = math.sqrt(left), float(d.o[i, 15])
        up, down = spot * math.exp(sd), spot * math.exp(-sd)
        theirs = chain_odds(chain, up, "C"), chain_odds(chain, down, "P")
        if None in theirs:
            continue
        close = float(d.c[at[expiry], -1])
        hits = float(close > up), float(close < down)
        ours = _phi(-1 - sd / 2), _phi(-1 + sd / 2)
        weeks.setdefault(expiry, []).append(sum((a - h) ** 2 - (b - h) ** 2 for a, b, h in zip(ours, theirs, hits)))
    return score_report(name, np.array([np.mean(x) for x in weeks.values()]),
                        **{"Expiry weeks": len(weeks), "Trading days": sum(len(x) for x in weeks.values())})


# ------------------------------------------------------------------ 7. swing stock ranking
def shares(raw: bytes) -> set:
    """NSE company shares only: no exchange traded funds (their ISIN starts INF)."""
    return {lake_name(r["trading_symbol"]) for r in _instrument_rows(raw)
            if r["segment"] == "CASH" and r["instrument_type"] == "EQ" and r["exchange"] == "NSE"
            and r["series"] in ("EQ", "BE") and r["isin"].startswith("INE")}


def one_stock(lake: Lake, symbol: str) -> dict:
    t = read(lake, "nse", symbol)
    days = t["session_date"].to_pylist()
    o, c, v = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "close", "volume"))
    cut = [0] + [i for i in range(1, len(days)) if days[i] != days[i - 1]] + [len(days)]
    return {days[a]: (o[a], c[z - 1], float(c[a:z] @ v[a:z])) for a, z in zip(cut[:-1], cut[1:]) if z > a}


def stock_panel(lake: Lake, calendar: list, raw: bytes) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    stored = {m["symbol"] for k, _ in lake.store.list("bars/")
              if (m := _PART_KEY.match(k)) and m["market"] == "nse" and m["timeframe"] == "1m"}
    names = sorted(stored & shares(raw))
    at = {d: i for i, d in enumerate(calendar)}
    panel = np.full((3, len(calendar), len(names)), np.nan)
    with ThreadPoolExecutor(8) as pool:
        for j, days in enumerate(pool.map(lambda s: one_stock(lake, s), names)):
            for d, row in days.items():
                if d in at:
                    panel[:, at[d], j] = row
            if j % 100 == 99:
                print(f"  stocks read: {j + 1} of {len(names)}", flush=True)
    return panel[0], panel[1], panel[2]


def _ic(score: np.ndarray, later: np.ndarray) -> float:
    a, b = (np.argsort(np.argsort(x)).astype(float) for x in (score, later))
    return float(np.corrcoef(a, b)[0, 1])


def held_return(o: np.ndarray, c: np.ndarray, first: int, last: int) -> np.ndarray:
    """Bought at the open of `first`, sold at the close of `last`. A stock with no close that day is valued at its last
    one. A day that moves over 25% from the close before it counts as flat, as a split would look like that."""
    path = c[first:last + 1].copy()
    path[0] = np.where(np.isfinite(path[0]), path[0], o[first])
    for i in range(1, len(path)):
        path[i] = np.where(np.isfinite(path[i]), path[i], path[i - 1])
    steps = path[1:] / path[:-1] - 1
    return path[0] / o[first] * np.prod(np.where(np.abs(steps) > 0.25, 1.0, 1 + steps), axis=0) - 1


def ranking(calendar: list, o: np.ndarray, c: np.ndarray, value: np.ndarray,
            pick: int = 200, hold: int = 20, factors: int = 5) -> list[dict]:
    ret = np.full(c.shape, np.nan)
    ret[1:] = c[1:] / c[:-1] - 1
    ret = np.where(np.abs(ret) > 0.25, np.nan, ret)              # an unexplained jump is likely a split
    years = np.array([d.year for d in calendar])
    weeks: list = []
    for i, d in enumerate(calendar):
        if not weeks or d.isocalendar()[:2] != calendar[weeks[-1][0]].isocalendar()[:2]:
            weeks.append([])
        weeks[-1].append(i)
    rows: dict = {"reversal": [], "momentum": []}
    for now, after in zip(weeks[:-1], weeks[1:]):
        end, first, last = now[-1], after[0], after[-1]
        year = years[first]
        if year < 2021 or end < 252:
            continue
        traded = np.nansum(value[years == year - 1], axis=0)
        window = ret[end - 251:end + 1]
        ok = (traded > 0) & (np.isfinite(window).sum(axis=0) >= 200) & np.isfinite(c[end])     # all known at `end`
        names = np.flatnonzero(ok)
        names = names[np.argsort(traded[names])[::-1][:pick]]
        if len(names) < min(pick, 2 * hold):
            continue
        r = np.nan_to_num(window[:, names])
        z = (r - r.mean(axis=0)) / np.where(r.std(axis=0) > 0, r.std(axis=0), 1)
        common = z @ np.linalg.svd(z, full_matrices=False)[2][:factors].T
        design = np.column_stack([np.ones(len(r)), common])
        left = r - design @ np.linalg.lstsq(design, r, rcond=None)[0]
        live = np.isfinite(o[first, names])          # one with no opening price next week cannot be bought
        if live.sum() < min(pick, 2 * hold):         # too few could be bought to compare anything
            continue
        later = held_return(o[:, names[live]], c[:, names[live]], first, last)
        week_reversal = -r[-5:, live].sum(axis=0)
        long_momentum = np.prod(1 + r[-60:, live], axis=0) - 1
        for label, score in (("reversal", -left[-5:].sum(axis=0)), ("momentum", left[-20:].sum(axis=0))):
            score = score[live]
            top = np.argsort(score)[::-1][:hold]
            mine = _ic(score, later)
            rows[label].append((year, mine - _ic(week_reversal, later), mine - _ic(long_momentum, later),
                                float(later[top].mean() - 2 * 0.00111 - later.mean())))
    out = []
    labels = {"reversal": "bought the 20 that fell most in a week", "momentum": "bought the 20 that rose most in four weeks"}
    for label, rs in rows.items():
        a = np.array(rs) if rs else np.empty((0, 4))
        by_year = {y: a[a[:, 0] == y, 3].sum() for y in (2021, 2022, 2023, 2024)}
        good = sum(v > 0 for v in by_year.values())
        p = max(chance(a[:, 1]), chance(a[:, 2]))                 # it has to beat both rivals
        ok = bool(len(a) and a[:, 1].mean() > 0 and a[:, 2].mean() > 0 and a[:, 3].mean() > 0 and good >= 3)
        out.append({"name": f"Stocks, common moves removed, {labels[label]}", "p": p, "ok": ok, "Weeks": len(a),
                    "Rank score over 1 week reversal": float(a[:, 1].mean()) if len(a) else 0.0,
                    "Rank score over 12 week momentum": float(a[:, 2].mean()) if len(a) else 0.0,
                    "Weekly % over the 200, after charges": round(float(a[:, 3].mean() * 100), 3) if len(a) else 0.0,
                    "Years up": f"{good} of 4"})
    return out


# ------------------------------------------------------------------ 8. GJR-GARCH
def gjr_forecast(closes: np.ndarray, warm: int = 250, refit: int = 20) -> np.ndarray:
    """Each day's variance from GJR-GARCH fitted on earlier returns: falls may raise it more than rises."""
    r = np.r_[0.0, np.diff(np.log(closes))] * 100
    out = np.full(len(r), np.nan)
    sig = lambda v: 1 / (1 + math.exp(-max(min(v, 30.0), -30.0)))

    def unpack(z):
        hold = 0.9999 * sig(z[1])
        news = hold * sig(z[2])
        down = sig(z[3])
        # alpha + gamma / 2 is `news`; the share of it that only falls carry is `down`.
        return math.exp(max(min(z[0], 20.0), -30.0)), news * (1 - down), 2 * news * down, hold - news

    def path(x, z, start):
        w, a, g, b = unpack(z)
        h, out_ = start, [start]
        for v in x.tolist():
            h = w + (a + (g if v < 0 else 0.0)) * v * v + b * h
            out_.append(h)
        return np.array(out_)

    z = np.array([math.log(0.05), math.log(0.95 / 0.05), math.log(0.1 / 0.9), 0.0])
    for t in range(warm, len(r), refit):
        x = r[1:t]
        start = float(x.var())

        def nll(q):
            h = path(x, q, start)[:-1]
            return 0.5 * float(np.sum(np.log(h) + x * x / h))

        z = _nelder_mead(nll, z)
        to = min(t + refit, len(r))
        h = path(r[1:to], z, start)                               # h[i] is the variance of day i + 1
        out[t:to] = h[t - 1:to - 1] / 1e4
    return out


def gjr(d: Days, variance: np.ndarray, symbol: str) -> dict:
    har = level_matched(har_forecast(variance)[:d.n], variance)
    mine = level_matched(gjr_forecast(d.c[:, -1]), variance)
    gain = np.where(d.years >= 2021, qlike(variance, har) - qlike(variance, mine), np.nan)
    return score_report(f"GJR-GARCH, {symbol}, tomorrow's variance against HAR", gain)


# ------------------------------------------------------------------ the run
def measured_variance(d: Days) -> np.ndarray:
    """5 minute squared moves plus the squared gap, as the Next day page measures a day."""
    five = d.c[:, 4::5]
    moves = np.diff(np.log(np.column_stack([d.o[:, 0], five])), axis=1)
    gap = np.r_[0.0, np.log(d.o[1:, 0] / d.c[:-1, -1])]
    return np.maximum((moves ** 2).sum(axis=1) + gap ** 2, 1e-12)


def index_tries(lake: Lake, market: str, symbol: str, vix: dict, scored: list[int], need: int, say) -> list[dict]:
    t = read(lake, market, symbol)
    d, var = to_days(t), forecast_variance(t, vix)
    measured = measured_variance(d)
    out = []
    say(out, touch(d, var, symbol))
    say(out, [markov_day(d, measured, symbol), markov_blocks(d, symbol)])
    say(out, forced(d, var, symbol, scored, need))
    say(out, gaps(d, symbol, scored, need))
    say(out, pull_back(near_future(lake, market, symbol), symbol, scored, need))
    say(out, [gjr(d, measured, symbol)])
    print(f"{symbol}: {d.n} days, {overnight_share(d) * 100:.0f}% of the movement happens overnight", flush=True)
    return out


def _say(out: list, new: list) -> None:
    for r in new:
        out.append(r)
        print(json.dumps({k: v for k, v in r.items() if k != "ok"}), flush=True)


def verdicts(results: list[dict]) -> list[dict]:
    for r, p in zip(results, holm([r["p"] for r in results])):
        r["chance after counting all tries"] = round(p, 4)
        r["verdict"] = "PASS" if r["ok"] and p <= LEVEL else "fail"
    return results


def stored_vix(lake: Lake) -> dict:
    """India VIX at each close from the stored bars only. No broker login is used."""
    t = read(lake, "nse", "INDIAVIX")
    out = {d: float(v) for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist())}   # last bar wins
    if len(out) <= 1000:
        raise RuntimeError(f"Only {len(out)} days of India VIX are stored from {START} to {END}; more than 1000 are needed.")
    return out


def run(lake: Lake) -> dict:
    vix = stored_vix(lake)
    bars = lake.read_bars("nse", "INDIAVIX", "1m", START, f"{OPTION_LAST + timedelta(days=1)}", hours=HOURS)
    vix_late = {d: float(v) for d, v in zip(bars["session_date"].to_pylist(), bars["close"].to_pylist())}
    results: list = []
    for market, symbol in INDICES:
        results += index_tries(lake, market, symbol, vix, [2020, 2021, 2022, 2023, 2024], 4, _say)
    _say(results, [option_odds(lake, vix_late)])
    calendar = to_days(read(lake, "nse", "NIFTY")).dates
    _say(results, ranking(calendar, *stock_panel(lake, calendar, _get(INSTRUMENTS_URL))))
    if len(results) != TRIES:
        raise RuntimeError(f"{len(results)} tries were run, the rules count {TRIES}")
    verdicts(results)
    passed = [r["name"] for r in results if r["verdict"] == "PASS"]
    print(f"\n{len(passed)} of {TRIES} tries passed", *passed, sep="\n", flush=True)
    out = {"tries": results, "passed": passed}
    if any("NIFTY" in n for n in passed):
        print("\nSame rules on SENSEX:", flush=True)
        # SENSEX starts in 2023, so it is a cross check on the direction of the result, not a second exam.
        again = index_tries(lake, *CROSS, vix, [2023, 2024], 2, _say)
        wanted = {n.replace("BANKNIFTY", "SENSEX").replace("NIFTY", "SENSEX") for n in passed}
        out["sensex"] = [r for r in again if r["name"] in wanted]
    return out


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    out = run(Lake.from_env())
    with open(args[0] if args else "reel_results.json", "w") as f:
        json.dump(out, f, indent=1, default=float)


if __name__ == "__main__":
    main()
