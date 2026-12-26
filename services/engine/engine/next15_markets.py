"""The next 15 minutes on NQ, ES, BTC, Nifty, Bank Nifty and Sensex: which way, how far, and what follows event X.

Rules written before the first run on real data. Asked at every 5 minute close, from 15 minutes after the session
opens to 15 minutes before it closes.

Markets    NQ, ES: regular New York hours, 09:30 to 16:00, sessions before 2025-07-01 (stitched series for levels
           across days, prices as traded within a day). BTC: BTCUSDT perpetual from Binance, the whole UTC day,
           days before 2025-07-01. NIFTY, BANKNIFTY, SENSEX: spot, 09:15 to 15:30 IST, days before 2024-11-18.
           Later days are kept unseen and are never read here.
Days       5 minute bars built by the clock. A slot with no trade is flat at the last price. A day with fewer than
           95% of its slots (70 of 75 for India), or without its first slot, is left out.
Questions  up: is the price 15 minutes later above the price now (ties left out). directional: is the net move at
           least half of those 15 minutes' high to low range. size: the sum of the three bars' Parkinson variances.
Models     line: a ridge logistic regression (size: a line in logs). trees: LightGBM with TREE, never tuned. Both
           are fitted on earlier days only and refitted every 20 days; the first days only train.
Rivals     up, directional: how often it happened at that time of day before, and the line given only the clock.
           size: the usual size at that time leaned towards the last 15 minutes' or the whole day's size so far by the
           weight that had scored best, and the line given only the clock and the usual sizes.
           The clock rival is there because a share counted one time of day at a time is noisy: a fitted model beats
           it on pure random numbers (tests/test_next15_markets.py).
Pass       MODEL_TRIES (6 markets, 3 questions, 2 models), so the one sided Newey-West chance of luck of the daily
           score gain over every rival must be below 0.05 / MODEL_TRIES, above zero in both halves of the days, and
           above zero on the paired market. An up pass must also hold with the 15 minutes started 5 minutes later.
           Trees replace the line only if they also pass against it. India's line is not a new test (next15_study.py,
           desk15_study.py): it is computed only as the trees' rival.
X events   EVENTS, up side and down side apart, the first time each day. Outcomes: share up, against that time of
           day before and against all times of day before; and the size of the move, against the usual at that time and
           against the usual leaned by today's size. The worse of the two comparisons is the result. EVENT_TRIES of
           them: two sided chance of luck below 0.05 / EVENT_TRIES, the same sign in both halves and on the paired
           market. Fewer than 30 days: too few.

Unseen     Run once with "exam", on the user's yes (25 December 2026): only what passed on NQ, ES and BTC (EXAM_MODELS
           and EXAM_EVENTS), the same models and settings, each day still predicted from the days before it, judged
           only from 2025-07-01 to 2026-12-23. Same rivals, both halves, the pair, the late start for up, the sign
           found before, and a chance of luck below 0.05 / 15.

Costs are shown beside direction results and decide nothing. No trade is tested. Prints counts and rates only, never
price rows. Writes nothing to the lake. Run: python -m engine.next15_markets OUTPUT.json
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pyarrow as pa

from . import day_study as ds
from . import next15_study as nx
from .lake import Lake
from .nextday import qlike
from .update_study import WEIGHTS, best_so_far, rescale
from .vol_study import _clean, newey_west_chance

AHEAD = 3                                   # 5 minute bars in 15 minutes
QUESTIONS = ("up", "directional", "size")
MODEL_TRIES, EVENT_TRIES, LUCK, FEWEST = 36, 152, 0.05, 30
EVENTS = ("gap", "first_30_break", "yesterday_break", "overnight_break", "sharp_move", "volume_surge", "stretched",
          "partner_leads")
RECENT, RANGE_DAYS, VOLUME_DAYS, VOL_DAYS = 250, 20, 20, 22
TINY = 1e-12
CLOCK_X = [0, 10, 11]                       # constant, time of day, its square
CLOCK_Z = [0, 1, 6, 7, 8]                   # constant, usual size at this time, usual day, time of day, its square
TREE = {"num_leaves": 8, "max_depth": 3, "learning_rate": 0.05, "min_data_in_leaf": 500, "lambda_l2": 1.0,
        "verbosity": -1, "seed": 7, "deterministic": True, "force_row_wise": True}
ROUNDS = 100


@dataclass(frozen=True)
class Spec:
    market: str
    symbol: str
    first: str
    end: str                # the first session that is not read
    zone: str
    opens: int              # seconds after local midnight
    slots: int
    least: int
    partner: str | None
    cost: float             # a round trip with 2 ticks of slippage a fill, in points
    percent_cost: float = 0.0
    gap: bool = True
    first_30: bool = True
    overnight: bool = False
    volume: bool = False
    vix: bool = False


def _us(symbol: str, partner: str, cost: float) -> Spec:
    return Spec("cme", symbol, "2021-12-01", "2025-07-01", "America/New_York", 9 * 3600 + 1800, 78, 74, partner, cost,
                overnight=True, volume=True)


def _india(market: str, symbol: str, partner: str, cost: float) -> Spec:
    return Spec(market, symbol, "2020-01-01", "2024-11-18", "Asia/Kolkata", 9 * 3600 + 900, 75, 70, partner, cost,
                vix=True)


MARKETS = {
    "NQ": _us("NQ", "ES", 1.26), "ES": _us("ES", "NQ", 1.10),
    "BTC": Spec("binance-perp", "BTCUSDT", "2022-01-01", "2025-07-01", "UTC", 0, 288, 274, None, 0.0, 0.10,
                gap=False, first_30=False, volume=True),
    "NIFTY": _india("nse", "NIFTY", "BANKNIFTY", 15.4), "BANKNIFTY": _india("nse", "BANKNIFTY", "NIFTY", 38.3),
    "SENSEX": _india("bse", "SENSEX", "NIFTY", 46.5),
}
TRIED_BEFORE = ("NIFTY", "BANKNIFTY", "SENSEX")      # their line was tested in next15_study.py and desk15_study.py

# What passed on the days up to 2025-06-30 (run 51719405587), and so is checked once on the unseen days.
EXAM_END = "2026-12-24"                                      # the first session not read
EXAM_MODELS = (("NQ", "size", "line"), ("ES", "size", "line"), ("BTC", "up", "trees"), ("BTC", "directional", "trees"))
EXAM_EVENTS = (("NQ", "first_30_break:up", "size", -1), ("BTC", "yesterday_break:up", "size", 1),
               ("BTC", "yesterday_break:down", "up", 1), ("BTC", "yesterday_break:down", "size", 1),
               ("BTC", "sharp_move:up", "size", 1), ("BTC", "sharp_move:down", "up", 1),
               ("BTC", "sharp_move:down", "size", 1), ("BTC", "volume_surge:up", "size", 1),
               ("BTC", "volume_surge:down", "size", 1), ("BTC", "stretched:up", "size", 1),
               ("BTC", "stretched:down", "size", 1))
EXAM_BAR = LUCK / (len(EXAM_MODELS) + len(EXAM_EVENTS))


@dataclass
class Grid:
    dates: list
    o: np.ndarray            # days x slots, NaN after the last bar of a short day
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    v: np.ndarray
    bars: np.ndarray
    prev_close: np.ndarray   # the session before, in today's prices
    prev_high: np.ndarray
    prev_low: np.ndarray
    night_high: np.ndarray
    night_low: np.ndarray

    @property
    def n(self) -> int:
        return len(self.dates)

    @property
    def full(self) -> np.ndarray:
        return self.bars == self.o.shape[1]


# ------------------------------------------------------------------ data
def build(spec: Spec, dates: list, second: np.ndarray, o, h, l, c, v, shift: np.ndarray | None = None) -> Grid:
    """Bars in time order (any length up to 5 minutes) as a days x slots grid. `second` is each bar's UTC second and
    `shift` what to add to its prices to put all days on one scale (the stitched series less the prices as traded)."""
    zone, S = ZoneInfo(spec.zone), spec.slots
    shift = np.zeros(len(o)) if shift is None else shift
    first = [0] + [i for i in range(1, len(dates)) if dates[i] != dates[i - 1]] + [len(dates)]
    rows = {k: [] for k in ("date", "o", "h", "l", "c", "v", "bars", "prev", "night")}
    before = None                                            # (date, close, high, low) on the common scale
    for a, z in zip(first[:-1], first[1:]):
        day = dates[a]
        offset = int(datetime(day.year, day.month, day.day, 12, tzinfo=zone).utcoffset().total_seconds())
        local = (second[a:z] + offset) % 86400
        slot = (local - spec.opens) // 300
        inside = (slot >= 0) & (slot < S)
        night = (local < spec.opens) | (local >= 18 * 3600) if spec.overnight else np.zeros(z - a, bool)
        if not inside.any():
            continue
        s, at = shift[a:z][inside], slot[inside]
        io, ih, il, ic, iv = (x[a:z][inside] for x in (o, h, l, c, v))
        have, start = np.unique(at, return_index=True)
        end = np.r_[start[1:], len(at)] - 1
        here = (float(ic[-1] + s[-1]), float((ih + s).max()), float((il + s).min()))
        if len(have) >= spec.least and have[0] == 0:
            n = int(have[-1]) + 1
            bar = {k: np.full(S, np.nan) for k in "ohlcv"}
            bar["o"][have], bar["c"][have] = io[start], ic[end]
            bar["h"][have], bar["l"][have] = np.maximum.reduceat(ih, start), np.minimum.reduceat(il, start)
            bar["v"][have] = np.add.reduceat(iv, start)
            for j in range(1, n):
                if np.isnan(bar["o"][j]):
                    bar["o"][j] = bar["h"][j] = bar["l"][j] = bar["c"][j] = bar["c"][j - 1]
                    bar["v"][j] = 0.0
            for k in "ohlcv":
                rows[k].append(bar[k])
            rows["date"].append(day)
            rows["bars"].append(n)
            back = float(s[0])
            near = before is not None and (day - before[0]).days <= 6
            rows["prev"].append([x - back for x in before[1:]] if near else [np.nan] * 3)
            rows["night"].append([h[a:z][night].max(), l[a:z][night].min()] if night.any() else [np.nan] * 2)
        before = (day, *here)
    stack = lambda k: np.array(rows[k]) if rows[k] else np.empty((0, S))
    prev = np.array(rows["prev"]).reshape(-1, 3)
    night = np.array(rows["night"]).reshape(-1, 2)
    return Grid(rows["date"], stack("o"), stack("h"), stack("l"), stack("c"), stack("v"),
                np.array(rows["bars"], int), *prev.T, *night.T)


def _columns(t: pa.Table):
    second = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    return (t["session_date"].to_pylist(), second,
            *(np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float)
              for k in ("open", "high", "low", "close", "volume")))


def load(lake: Lake, spec: Spec) -> Grid:
    """Sessions before spec.end only. The later ones are the unseen days."""
    end = date.fromisoformat(spec.end)

    def read(symbol: str, timeframe: str) -> pa.Table:
        t = lake.read_bars(spec.market, symbol, timeframe, spec.first, spec.end)
        keep = np.array([d < end for d in t["session_date"].to_pylist()], bool)
        return t.filter(pa.array(keep, pa.bool_()))

    if spec.market == "cme":
        raw, joined = read(f"{spec.symbol}_RAW", "1m"), read(spec.symbol, "1m")
        if raw.num_rows != joined.num_rows or not raw["ts"].equals(joined["ts"]):
            raise RuntimeError(f"{spec.symbol}: the stitched and as-traded series do not have the same bars")
        dates, second, o, h, l, c, v = _columns(raw)
        shift = np.asarray(joined["close"].to_numpy(zero_copy_only=False), dtype=float) - c
    elif spec.market == "binance-perp":
        # The BTC exam was planned on Binance's perpetual, so it keeps reading Binance's archive (binance.py).
        from . import binance
        t = binance.read_bars(spec.market, spec.symbol, "5m", f"{spec.first}T00:00:00+00:00", f"{spec.end}T00:00:00+00:00")
        dates, second, o, h, l, c, v = _columns(t)
        shift = None
    else:
        t = lake.read_bars(spec.market, spec.symbol, "1m", spec.first, spec.end, hours="09:15-15:30 Asia/Kolkata")
        dates, second, o, h, l, c, v = _columns(t)
        shift = None
    return build(spec, dates, second, o, h, l, c, v, shift)


# ------------------------------------------------------------------ what was known
def times(spec: Spec) -> range:
    """How many bars have closed when the question is asked."""
    return range(AHEAD, spec.slots - AHEAD + 1)


def prices(g: Grid) -> np.ndarray:
    return np.column_stack([g.o[:, 0], g.c])                 # price[:, k] is the price after k bars


def usual_move(price: np.ndarray, full: np.ndarray, k: int) -> np.ndarray:
    """The root mean square 15 minute move ending at k on earlier days."""
    x = np.log(price[:, k] / price[:, k - AHEAD])
    known = full & np.isfinite(x)
    return np.sqrt(np.maximum(ds.past_share_of_mean(np.where(known, x, 0) ** 2, known), TINY))


def trailing(x: np.ndarray, days: int, how) -> np.ndarray:
    """`how` (a median or mean over rows) of the `days` rows before each row. NaN until there are that many."""
    out = np.full(x.shape, np.nan)
    for t in range(days, len(x)):
        out[t] = how(x[t - days:t], axis=0)
    return out


def table(spec: Spec, g: Grid, partner: Grid | None = None, vix_by_day: dict | None = None, delay: int = 0) -> dict:
    """Days x times: the inputs, what then happened and how often it had happened before."""
    price, full, S, ks = prices(g), g.full, spec.slots, list(times(spec))
    moves = np.diff(np.log(price), axis=1)
    park = np.log(g.h / g.l) ** 2 / (4 * np.log(2))
    day_var = np.where(full, np.sum(moves ** 2, axis=1), np.nan)
    have = np.flatnonzero(full)
    known_var = np.full(g.n, np.nan)
    for j in range(VOL_DAYS, len(have) + 1):                 # the usual day, from the full days before this one
        stop = have[j] + 1 if j < len(have) else g.n
        known_var[have[j - 1] + 1:stop] = day_var[have[j - VOL_DAYS:j]].mean()
    sigma = np.sqrt(np.maximum(known_var, TINY))
    gap = np.nan_to_num(np.log(g.o[:, 0] / g.prev_close) / sigma) if spec.gap else None
    before = np.r_[np.nan, np.log(g.c[np.arange(g.n), g.bars - 1] / g.o[:, 0])[:-1]]
    other = None
    if partner is not None:
        where = {d: i for i, d in enumerate(partner.dates)}
        other = np.array([prices(partner)[where[d]] if d in where else np.full(S + 1, np.nan) for d in g.dates])
        other_full = np.array([d in where and bool(partner.full[where[d]]) for d in g.dates])
    vix = None
    if spec.vix:
        days_with = sorted(vix_by_day or {})
        at = np.searchsorted(np.array([d.toordinal() for d in days_with]), [d.toordinal() for d in g.dates]) - 1
        vix = np.array([np.log(vix_by_day[days_with[i]]) if i >= 0 else np.nan for i in at])

    shape = (g.n, len(ks))
    X, Z = [], []                                            # one list of columns a time
    y = {q: np.full(shape, np.nan) for q in QUESTIONS}
    base = {q: np.full(shape, np.nan) for q in ("up", "directional")}
    usual_size, recent, today, ahead = (np.full(shape, np.nan) for _ in range(4))
    for i, k in enumerate(ks):
        now = price[:, k]
        usual15 = usual_move(price, full, k)
        last15 = np.log(now / price[:, k - 3])
        so_far = np.maximum(np.sum(moves[:, :k] ** 2, axis=1), TINY)
        known = full & np.isfinite(so_far)
        usual_so_far = np.maximum(ds.past_share_of_mean(np.where(known, so_far, 0), known), TINY)
        top, bottom = g.h[:, :k].max(axis=1), g.l[:, :k].min(axis=1)
        width = np.maximum(top - bottom, TINY)
        top15, bottom15 = g.h[:, k - 3:k].max(axis=1), g.l[:, k - 3:k].min(axis=1)
        cols = [np.ones(g.n), np.log(now / price[:, k - 1]) / usual15, last15 / usual15,
                np.log(now / price[:, max(k - 12, 0)]) / usual15, np.log(now / g.o[:, 0]) / sigma,
                (now - bottom) / width - 0.5, np.abs(now - price[:, k - 3]) / np.maximum(top15 - bottom15, TINY),
                np.abs(now - g.o[:, 0]) / width, np.abs(last15) / usual15, np.log(so_far / usual_so_far),
                np.full(g.n, k / S), np.full(g.n, (k / S) ** 2), np.nan_to_num(before / sigma)]
        extra = []
        if spec.gap:
            cols.append(gap)
        if spec.volume:
            volume15 = g.v[:, k - 3:k].sum(axis=1)
            usual_volume = trailing(volume15[:, None], VOLUME_DAYS, np.nanmean)[:, 0]
            extra.append(np.nan_to_num(np.log((volume15 + 1) / (usual_volume + 1))))
        if vix is not None:
            extra.append(vix)
        if other is not None:
            theirs = usual_move(other, other_full, k)
            cols += [np.nan_to_num(np.log(other[:, k] / other[:, k - n]) / theirs) for n in (1, 3)]
        X.append(np.column_stack(cols + extra))

        after = park[:, k:k + AHEAD].sum(axis=1)
        size_known = full & np.isfinite(after)
        usual = np.maximum(ds.past_share_of_mean(np.where(size_known, after, 0), size_known), TINY)
        usual_size[:, i] = usual
        last = park[:, k - 3:k].sum(axis=1)
        sofar = park[:, :k].sum(axis=1)
        for ratio, x in ((recent, last), (today, sofar)):
            ok = full & np.isfinite(x)
            ratio[:, i] = x / np.maximum(ds.past_share_of_mean(np.where(ok, x, 0), ok), TINY)
        Z.append(np.column_stack(
            [np.ones(g.n), np.log(usual), np.log(3 * park[:, k - 1] + TINY), np.log(last + TINY),
             np.log(3 * park[:, max(k - 12, 0):k].mean(axis=1) + TINY), np.log(3 * sofar / k + TINY),
             np.log(sigma ** 2), np.full(g.n, k / S), np.full(g.n, (k / S) ** 2)] + extra))

        if k + delay + AHEAD > S:
            continue
        start, stop = price[:, k + delay], price[:, k + delay + AHEAD]
        hi = g.h[:, k + delay:k + delay + AHEAD].max(axis=1)
        lo = g.l[:, k + delay:k + delay + AHEAD].min(axis=1)
        y["up"][:, i] = np.where(full & (stop != start), stop > start, np.nan)
        y["directional"][:, i] = np.where(full, np.abs(stop - start) / np.maximum(hi - lo, TINY) >= ds.TREND, np.nan)
        y["size"][:, i] = np.where(full, np.maximum(park[:, k + delay:k + delay + AHEAD].sum(axis=1), TINY), np.nan)
        ahead[:, i] = np.where(full, stop - start, np.nan)
        for q in base:
            ok = np.isfinite(y[q][:, i]) & full
            base[q][:, i] = ds.past_share_of_mean(np.where(ok, y[q][:, i], 0), ok)
    X, Z = np.stack(X, axis=1), np.stack(Z, axis=1)
    X[~full], Z[~full] = np.nan, np.nan
    return {"X": X, "Z": Z, "y": y, "base": base, "usual": usual_size, "recent": recent, "today": today,
            "ahead": ahead}


# ------------------------------------------------------------------ forecasts
def walk_trees(X: np.ndarray, y: np.ndarray, binary: bool, first: int) -> tuple[np.ndarray, np.ndarray]:
    """LightGBM forecasts from earlier days only, and the training error variance behind each (for logs)."""
    import lightgbm as lgb                      # installed for the study run, not part of the site

    out, spread = np.full(y.shape, np.nan), np.full(y.shape, np.nan)
    ok = np.isfinite(X).all(axis=2)
    use = ok & np.isfinite(y)
    days_before = np.r_[0, np.cumsum(use.any(axis=1))][:-1]
    params = TREE | {"objective": "binary" if binary else "regression"}
    model, var = None, 0.0
    for t in range(len(y)):
        if days_before[t] < first:
            continue
        if model is None or t % ds.REFIT == 0:
            A, b = X[:t][use[:t]], y[:t][use[:t]]
            model = lgb.train(params, lgb.Dataset(A, label=b), num_boost_round=ROUNDS)
            var = 0.0 if binary else float(np.var(b - model.predict(A)))
        if ok[t].any():
            out[t, ok[t]] = model.predict(X[t, ok[t]])
            spread[t, ok[t]] = var
    return out, spread


def walk_log_line(Z: np.ndarray, v: np.ndarray) -> np.ndarray:
    """exp of a line in logs fitted on earlier days, refitted every 20 days."""
    y, out = np.log(v), np.full(v.shape, np.nan)
    ok = np.isfinite(Z).all(axis=2)
    use = ok & np.isfinite(y)
    days_before = np.r_[0, np.cumsum(use.any(axis=1))][:-1]
    fitted = None
    for t in range(len(y)):
        if days_before[t] < ds.FIT_VARIANCE:
            continue
        if fitted is None or t % ds.REFIT == 0:
            A, b = Z[:t][use[:t]], y[:t][use[:t]]
            beta = np.linalg.lstsq(A, b, rcond=None)[0]
            fitted = beta, float(np.var(b - A @ beta))
        out[t, ok[t]] = np.exp(Z[t, ok[t]] @ fitted[0] + fitted[1] / 2)
    return out


def per_time(f: np.ndarray, actual: np.ndarray) -> np.ndarray:
    return np.column_stack([rescale(f[:, i], actual[:, i]) for i in range(f.shape[1])])


def lean(t: dict, ratio: str) -> np.ndarray:
    """The usual size leaned towards `ratio` by the weight that had scored best on earlier days, time by time."""
    v = t["y"]["size"]
    out = np.full(v.shape, np.nan)
    for i in range(v.shape[1]):
        cands = np.stack([rescale(t["usual"][:, i] * (1 - w + w * t[ratio][:, i]), v[:, i]) for w in WEIGHTS])
        out[:, i] = best_so_far(cands, v[:, i])
    return out


def compare(reference: np.ndarray, mine: np.ndarray) -> dict:
    """reference and mine are losses, days x times. One number a day: the average of reference less mine."""
    at = np.isfinite(reference) & np.isfinite(mine)
    days = at.sum(axis=1) >= reference.shape[1] // 2
    if days.sum() < 2:
        return {"days": int(days.sum())}
    at = at & days[:, None]
    gain = np.where(at, reference - mine, 0).sum(axis=1)[days] / at.sum(axis=1)[days]
    half = len(gain) // 2
    return {"days": int(days.sum()), "reference": float(reference[at].mean()), "model": float(mine[at].mean()),
            "gain": float(gain.mean()), "luck": newey_west_chance(gain),
            "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean())}


def tenths(said: np.ndarray, y: np.ndarray, ahead: np.ndarray, price_now: np.ndarray) -> dict:
    """The tenth of times the model leaned furthest down and up: what it said, what happened and the average move in
    the leaned direction, in points and percent."""
    at = np.isfinite(said) & np.isfinite(y)
    if not at.any():
        return {}
    low, high = np.quantile(said[at], [0.1, 0.9])
    out = {}
    for name, pick, side in (("down", at & (said <= low), -1), ("up", at & (said >= high), 1)):
        out[name] = {"times": int(pick.sum()), "said": float(said[pick].mean()), "happened": float(y[pick].mean()),
                     "points": float(side * ahead[pick].mean()),
                     "percent": float(100 * side * (ahead[pick] / price_now[pick]).mean())}
    return out


def judged(x: np.ndarray, keep: np.ndarray | None) -> np.ndarray:
    """x (days x times) with the days that are not judged blanked."""
    return x if keep is None else np.where(keep[:, None], x, np.nan)


def calls(spec: Spec, g: Grid, t: dict, up_only: bool = False, keep: np.ndarray | None = None) -> dict:
    out = {}
    price_now = prices(g)[:, list(times(spec))]
    for q in ("up",) if up_only else ("up", "directional"):
        y = t["y"][q]
        line = nx.walk(t["X"], y)
        clock = nx.walk(t["X"][:, :, CLOCK_X], y)
        boosted, _ = walk_trees(t["X"], y, True, ds.FIT_CHANCE)
        same = np.where(np.isfinite(line) & np.isfinite(boosted), 1.0, np.nan)
        same = judged(same, keep)
        loss = {"base": (t["base"][q] - y) ** 2 * same, "clock": (clock - y) ** 2 * same,
                "line": (line - y) ** 2 * same, "trees": (boosted - y) ** 2 * same}
        out[q] = {name: {f"over_{r}": compare(loss[r], loss[name]) for r in ("base", "clock")}
                  for name in ("line", "trees")}
        out[q]["trees"]["over_line"] = compare(loss["line"], loss["trees"])
        if q == "up":
            for name, said in (("line", line), ("trees", boosted)):
                out[q][name]["tenths"] = tenths(judged(said, keep), y, t["ahead"], price_now)
    return out


RIVALS = {"up": ("over_base", "over_clock"), "directional": ("over_base", "over_clock"),
          "size": ("over_recent", "over_day", "over_clock")}


def sizes(t: dict, keep: np.ndarray | None = None) -> dict:
    v = t["y"]["size"]
    line = per_time(walk_log_line(t["Z"], v), v)
    logs, spread = walk_trees(t["Z"], np.log(v), False, ds.FIT_VARIANCE)
    said = {"recent": lean(t, "recent"), "day": lean(t, "today"),
            "clock": per_time(walk_log_line(t["Z"][:, :, CLOCK_Z], v), v), "line": line,
            "trees": per_time(np.exp(logs + spread / 2), v)}
    same = judged(np.where(np.all([np.isfinite(f) for f in said.values()], axis=0), 1.0, np.nan), keep)
    loss = {name: qlike(v, f) * same for name, f in said.items()}
    out = {name: {f"over_{r}": compare(loss[r], loss[name]) for r in ("recent", "day", "clock")}
           for name in ("line", "trees")}
    out["trees"]["over_line"] = compare(loss["line"], loss["trees"])
    return out


# ------------------------------------------------------------------ X events
def past_tenth(x: np.ndarray) -> np.ndarray:
    """For each day, the 90th percentile of x over up to RECENT earlier days. NaN until 60 of them."""
    out = np.full(len(x), np.nan)
    for t in range(len(x)):
        past = x[max(t - RECENT, 0):t]
        past = past[np.isfinite(past)]
        if len(past) >= ds.LEAST:
            out[t] = np.quantile(past, 0.9)
    return out


def events(spec: Spec, g: Grid, partner: Grid | None = None) -> dict[tuple[str, str], np.ndarray]:
    """{(event, side): days x times, true where the event is present at that close}."""
    price, ks, full = prices(g), list(times(spec)), g.full
    shape = (g.n, len(ks))
    off = lambda: np.zeros(shape, bool)
    names = [n for n, on in zip(EVENTS, (spec.gap, spec.first_30, True, spec.overnight, True, spec.volume, True,
                                          partner is not None)) if on]
    out = {(n, side): off() for n in names for side in ("up", "down")}
    typical = (g.h + g.l + g.c) / 3
    weight = g.v if spec.volume else np.ones_like(g.v)
    with np.errstate(invalid="ignore", divide="ignore"):
        average = np.cumsum(typical * weight, axis=1) / np.cumsum(weight, axis=1)
    day_range = np.where(full, g.h.max(axis=1) - g.l.min(axis=1), np.nan)
    usual_range = trailing(day_range[:, None], RANGE_DAYS, np.nanmedian)[:, 0]
    slot_volume = trailing(g.v, VOLUME_DAYS, np.nanmean)
    first_high, first_low = g.h[:, :6].max(axis=1), g.l[:, :6].min(axis=1)
    if partner is not None:
        where = {d: i for i, d in enumerate(partner.dates)}
        other = np.array([prices(partner)[where[d]] if d in where else np.full(spec.slots + 1, np.nan) for d in g.dates])
        other_full = np.array([d in where and bool(partner.full[where[d]]) for d in g.dates])
    for i, k in enumerate(ks):
        now = price[:, k]
        if spec.gap and i == 0:                              # asked 15 minutes after the open
            gap = g.o[:, 0] - g.prev_close
            out["gap", "up"][:, i] = gap > usual_range / 4
            out["gap", "down"][:, i] = gap < -usual_range / 4
        if spec.first_30 and k > 6:
            out["first_30_break", "up"][:, i] = now > first_high
            out["first_30_break", "down"][:, i] = now < first_low
        out["yesterday_break", "up"][:, i] = now > g.prev_high
        out["yesterday_break", "down"][:, i] = now < g.prev_low
        if spec.overnight:
            out["overnight_break", "up"][:, i] = now > g.night_high
            out["overnight_break", "down"][:, i] = now < g.night_low
        last15 = np.log(now / price[:, k - 3])
        big = np.abs(last15) > past_tenth(np.where(full, np.abs(last15), np.nan))
        out["sharp_move", "up"][:, i], out["sharp_move", "down"][:, i] = big & (last15 > 0), big & (last15 < 0)
        if spec.volume:
            surge = (g.v[:, k - 1] >= 2 * slot_volume[:, k - 1]) & (slot_volume[:, k - 1] > 0)
            bar = price[:, k] - price[:, k - 1]
            out["volume_surge", "up"][:, i], out["volume_surge", "down"][:, i] = surge & (bar > 0), surge & (bar < 0)
        away = np.log(now / average[:, k - 1])
        far = np.abs(away) > past_tenth(np.where(full, np.abs(away), np.nan))
        out["stretched", "up"][:, i], out["stretched", "down"][:, i] = far & (away > 0), far & (away < 0)
        if partner is not None:
            theirs = np.log(other[:, k] / other[:, k - 3])
            lead = np.abs(theirs) > past_tenth(np.where(other_full, np.abs(theirs), np.nan))
            quiet = np.abs(last15) < usual_move(price, full, k)
            out["partner_leads", "up"][:, i] = lead & quiet & (theirs > 0)
            out["partner_leads", "down"][:, i] = lead & quiet & (theirs < 0)
    return out


def first_of_day(present: np.ndarray) -> np.ndarray:
    return present & (np.cumsum(present, axis=1) == 1)


def outcome(diff: np.ndarray) -> dict:
    """diff: one number a day with the event, in date order, what happened less what was usual."""
    if len(diff) < FEWEST:
        return {"days": len(diff)}
    one = newey_west_chance(diff)
    half = len(diff) // 2
    return {"days": len(diff), "gain": float(diff.mean()), "luck": float(2 * min(one, 1 - one)),
            "first_half": float(diff[:half].mean()), "second_half": float(diff[half:].mean())}


def worse(diffs: list[np.ndarray]) -> dict:
    """The comparison least sure of itself. Comparisons that point different ways count as luck."""
    rows = [outcome(d) for d in diffs]
    if "gain" not in rows[0]:
        return rows[0]
    row = dict(max(rows, key=lambda r: r["luck"]))
    if len({np.sign(r["gain"]) for r in rows}) > 1:
        row["luck"] = 1.0
    return row


def event_study(spec: Spec, g: Grid, t: dict, partner: Grid | None = None, keep: np.ndarray | None = None) -> dict:
    """For each event and side: share up and size of move against two usuals each."""
    y, root = t["y"]["up"], np.sqrt(t["y"]["size"])
    known = np.isfinite(y)
    count = np.r_[0, np.cumsum(known.sum(axis=1))][:-1]
    total = np.r_[0, np.cumsum(np.where(known, y, 0).sum(axis=1))][:-1]
    have = np.r_[0, np.cumsum(known.any(axis=1))][:-1]
    whole_day = np.where(have >= ds.LEAST, total / np.maximum(count, 1), np.nan)
    usual_up = [t["base"]["up"], np.repeat(whole_day[:, None], y.shape[1], axis=1)]
    at_time = np.column_stack([ds.past_share_of_mean(np.where(np.isfinite(root[:, i]), root[:, i], 0),
                                                     np.isfinite(root[:, i])) for i in range(root.shape[1])])
    usual_size = [at_time, np.sqrt(lean(t, "today"))]
    out = {}
    price_now = prices(g)[:, list(times(spec))]
    for (name, side), present in events(spec, g, partner).items():
        first = first_of_day(present & g.full[:, None])
        if keep is not None:
            first = first & keep[:, None]
        row = {}
        at = first & np.isfinite(y) & np.isfinite(usual_up[0]) & np.isfinite(usual_up[1])
        row["up"] = worse([y[at] - u[at] for u in usual_up])         # boolean picking keeps date order
        if at.any():
            row["up"] |= {"happened": float(y[at].mean()), "usual": float(usual_up[0][at].mean())}
        at = first & np.isfinite(root) & np.isfinite(usual_size[0]) & np.isfinite(usual_size[1])
        row["size"] = worse([root[at] / u[at] - 1 for u in usual_size])
        if at.any():
            row["size"]["times_usual"] = float((root[at] / usual_size[0][at]).mean())
        at = first & np.isfinite(t["ahead"])
        if at.any():
            row["points"] = float(t["ahead"][at].mean())
            row["percent"] = float(100 * (t["ahead"][at] / price_now[at]).mean())
        out[f"{name}:{side}"] = row
    return out


# ------------------------------------------------------------------ verdicts
def beats(score: dict, bar: float) -> bool:
    return bool("gain" in score and score["gain"] > 0 and score["luck"] < bar and score["first_half"] > 0
                and score["second_half"] > 0)


def model_verdicts(results: dict) -> dict:
    """{market: {question: "line" | "trees" | None}}: which model may be shown."""
    bar, out = LUCK / MODEL_TRIES, {}

    def passes(name: str, q: str, model: str) -> bool:
        score = results[name]["models"][q][model]
        rivals = RIVALS[q]
        if not all(beats(score[r], bar) for r in rivals):
            return False
        partner = MARKETS[name].partner
        if partner:                             # a market with a pair needs the pair's result to agree
            theirs = results.get(partner, {}).get("models", {}).get(q, {}).get(model, {})
            if not all(theirs.get(r, {}).get("gain", -1) > 0 for r in rivals):
                return False
        if q == "up":
            late = results[name].get("late", {}).get("up", {}).get(model, {})
            if not all(beats(late.get(r, {}), bar) for r in rivals):
                return False
        return True

    for name in results:
        out[name] = {}
        for q in QUESTIONS:
            trees = passes(name, q, "trees")
            if trees and beats(results[name]["models"][q]["trees"]["over_line"], bar):
                out[name][q] = "trees"
            elif name in TRIED_BEFORE:          # their line is not a new test
                out[name][q] = None
            else:
                out[name][q] = "line" if passes(name, q, "line") else "trees" if trees else None
    return out


def event_verdicts(results: dict) -> list[str]:
    """"market event:side outcome" for every X event that passes."""
    bar, out = LUCK / EVENT_TRIES, []
    for name, r in results.items():
        for key, row in r["events"].items():
            for label in ("up", "size"):
                s = row[label]
                if "gain" not in s or s["luck"] >= bar:
                    continue
                sign = np.sign(s["gain"])
                if sign == 0 or np.sign(s["first_half"]) != sign or np.sign(s["second_half"]) != sign:
                    continue
                partner = MARKETS[name].partner
                theirs = results.get(partner, {}).get("events", {}).get(key, {}).get(label, {}) if partner else {}
                if partner and np.sign(theirs.get("gain", 0)) != sign:
                    continue
                out.append(f"{name} {key} {label}")
    return out


# ------------------------------------------------------------------ one run
def study(spec: Spec, g: Grid, partner: Grid | None, vix_by_day: dict | None) -> dict:
    t = table(spec, g, partner, vix_by_day)
    models = calls(spec, g, t)
    models["size"] = sizes(t)
    bar = LUCK / MODEL_TRIES
    late = {}
    if any(all(beats(models["up"][m][r], bar) for r in RIVALS["up"]) for m in ("line", "trees")):
        late = calls(spec, g, table(spec, g, partner, vix_by_day, delay=1), up_only=True)
    full = g.full
    return {"days": int(full.sum()), "first": str(g.dates[0]), "last": str(g.dates[-1]), "cost_points": spec.cost,
            "cost_percent": spec.percent_cost, "models": models, "late": late,
            "events": event_study(spec, g, t, partner)}


def exam_verdicts(models: dict, late: dict, events: dict) -> dict:
    """{item: passed}. models and late are calls()/sizes() results by market; events are event_study() rows."""
    out = {}
    for name, q, model in EXAM_MODELS:
        score = models.get(name, {}).get(q, {}).get(model, {})
        ok = all(beats(score.get(r, {}), EXAM_BAR) for r in RIVALS[q])
        partner = MARKETS[name].partner
        if partner:
            theirs = models.get(partner, {}).get(q, {}).get(model, {})
            ok = ok and all(theirs.get(r, {}).get("gain", -1) > 0 for r in RIVALS[q])
        if q == "up":
            ok = ok and all(beats(late.get(name, {}).get(q, {}).get(model, {}).get(r, {}), EXAM_BAR) for r in RIVALS[q])
        out[f"{name} {q}"] = bool(ok)
    for name, key, label, sign in EXAM_EVENTS:
        s = events.get(name, {}).get(key, {}).get(label, {})
        ok = ("gain" in s and s["luck"] < EXAM_BAR
              and all(np.sign(s[k]) == sign for k in ("gain", "first_half", "second_half")))
        partner = MARKETS[name].partner
        if partner:
            ok = ok and np.sign(events.get(partner, {}).get(key, {}).get(label, {}).get("gain", 0)) == sign
        out[f"{name} {key} {label}"] = bool(ok)
    return out


def exam(lake: Lake) -> dict:
    """The one look at the unseen days. Prints only what is checked, beside the same figures on the earlier days, which
    must match the first run."""
    names = ("NQ", "ES", "BTC")
    specs = {n: replace(MARKETS[n], end=EXAM_END) for n in names}
    grids = {n: load(lake, specs[n]) for n in names}
    wanted = {(n, key) for n, key, _, _ in EXAM_EVENTS}
    wanted |= {(MARKETS[n].partner, key) for n, key in wanted if MARKETS[n].partner}
    out = {"models": {}, "late": {}, "events": {}, "earlier": {}}
    for n, spec in specs.items():
        g, partner = grids[n], grids.get(spec.partner) if spec.partner else None
        t = table(spec, g, partner)
        keep = np.array([d >= date.fromisoformat(MARKETS[n].end) for d in g.dates])
        for part, mask in (("unseen", keep), ("earlier", ~keep)):
            mine = [(q, m) for market, q, m in EXAM_MODELS if market == n]
            scores = {"size": sizes(t, mask)} if any(q == "size" for q, _ in mine) else calls(spec, g, t, keep=mask)
            picked = {q: {m: scores[q][m]} for q, m in mine}
            rows = event_study(spec, g, t, partner, keep=mask)
            rows = {key: row for key, row in rows.items() if (n, key) in wanted}
            if part == "unseen":
                out["models"][n], out["events"][n] = picked, rows
            else:
                out["earlier"][n] = {"models": picked, "events": rows}
        if any(q == "up" for market, q, _ in EXAM_MODELS if market == n):
            out["late"][n] = calls(spec, g, table(spec, g, partner, delay=1), up_only=True, keep=keep)
        out.setdefault("days", {})[n] = {"unseen": int((keep & g.full).sum()), "first": str(g.dates[int(np.argmax(keep))]),
                                         "last": str(g.dates[-1])}
        print(f"EXAM {n}: " + json.dumps(_clean({"days": out["days"][n], "unseen": out["models"][n],
                                                 "late": out["late"].get(n), "events": out["events"][n],
                                                 "earlier": out["earlier"][n]})), flush=True)
    out["passes"] = exam_verdicts(out["models"], out["late"], out["events"])
    print("Unseen passes:", json.dumps(out["passes"]), flush=True)
    return out


def run(lake: Lake, names: list[str] | None = None) -> dict:
    names = names or list(MARKETS)
    need = set(names) | {MARKETS[n].partner for n in names if MARKETS[n].partner}
    grids = {n: load(lake, MARKETS[n]) for n in MARKETS if n in need}
    vix = ds.vix_closes(lake)[0] if any(MARKETS[n].vix for n in names) else None
    results = {}
    for n in names:
        spec = MARKETS[n]
        results[n] = study(spec, grids[n], grids.get(spec.partner), vix)
        print(f"{n}: {json.dumps(_clean(results[n]))}", flush=True)
    out = {"markets": results, "models": model_verdicts(results), "events": event_verdicts(results)}
    print("Models that pass:", json.dumps(out["models"]), flush=True)
    print("Events that pass:", json.dumps(out["events"]), flush=True)
    return out


if __name__ == "__main__":
    what = sys.argv[2] if len(sys.argv) > 2 else None
    lake = Lake.from_env()
    result = _clean(exam(lake) if what == "exam" else run(lake, what.split(",") if what else None))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
