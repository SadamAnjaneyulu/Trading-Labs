"""Can the shape of the day be told early: will the rest of the session trend, stay in the middle or come back?

Written 25 December 2026 for NIFTY, BANKNIFTY, SENSEX and BTC. Every rule below is fixed before any day is scored.
A study of December 2026 (day_study.py, 8 trend calls on each of 3 indices, all failed) already read the dev days for
the same question, so its 24 tries are counted in the correction here.

Label     ER, the efficiency of the rest of the day from the decision time t to the close:
          ER = |close - price at t| / (high - low after t, the price at t included), on 1 minute bars.
          Classes: come back (ER below the 1/3 point of a driftless random walk's ER), middle, trend (above the 2/3
          point). The two points come from 20,000 simulated random walks with the same minutes left (10 steps a
          minute, seed 11). So a market that moves like a random walk has a third of days in each class, and any
          departure from a third is a fact about the market, not about the cut points. Size is not in the label:
          ER does not change when every move is scaled, so a big day is not a trend day by construction.
Times     09:15 (the open is known) and 09:45 (the first 30 minutes are known). BTC: 00:00 and 00:30 UTC.
Questions (first, no model) do day shapes differ from a random walk: class shares against a third each, the
          mean 30 minute variance ratio of the rest of the day against 1, ER's link to the day's size against the
          same link under a random walk, ER's day to day persistence, and the class shares year by year.
Hypotheses, each a feature group fed to the same multinomial logistic line (ridge 10 on standardised inputs):
  H1 early drive (09:45 only): ER of the first 30 minutes, their range against the expected first 30 minute range,
     their 5 minute variance ratio on 1 minute moves. Mechanism: order flow that starts one way keeps going.
  H2 opening shock (India): |gap| over HAR's expected daily move, India VIX at yesterday's close against HAR's
     expected move; at 09:45 also gap direction times first 30 minute direction. Mechanism: news at the open.
  H3 compression (Crabel's narrow range days): yesterday's range against the last 7 ranges, the NR7 flag,
     yesterday's whole day ER, HAR's expected variance ranked in its past 250 days.
  H4 shape regime (Kalman): a local level Kalman filter on the log 30 minute variance ratio of whole past days,
     its noise variances set by the method of moments on the first 250 days (all before scoring), and a 10 day
     average of past whole day ER. Mechanism: the mix of traders (hedgers, momentum, makers) changes slowly.
  H5 option positioning (NIFTY, BANKNIFTY; NSE's F&O and participant files of the previous session): unsigned
     gamma of the nearest expiry at the future's close (Black 76 on settle prices) against its past 250 day
     median, distance from the future to the strike with most open interest in expected daily moves, today is
     that expiry, Client net long share of index options, and that share times the gamma measure. Mechanism:
     dealers hedging gamma push with the move when short gamma and against it when long (Barbon and Buraschi
     2021, Baltussen et al. 2021); pinning near the big strike on expiry (Ni, Pearson, Poteshman 2005).
  H6 overnight US (India, from 24 Dec 2021): ES's move from India's last close to 09:14 against its past 60
     days, its size, its agreement with the gap, and at 09:45 with the first 30 minutes.
  H7 calendar: weekday.
  ALL every feature above that the instrument has, in the same line, and in boosted trees (two binary models of
     the ordered classes, 100 trees, depth 2, rate 0.05, 20 rows a leaf, as in ml.py).
Rivals    the past share of each class; and a simple rule: at 09:15 the class shares after yesterday's class, at
          09:45 the class shares in each third of the first 30 minutes' ER (thirds from earlier days).
Fitting   walk forward: refit every 20 days on all earlier days with a label, from 250 days on.
Pass      on the multiclass log loss: lower than both rivals over the scored days, lower than the past shares in
          each half, and the larger of the two one sided Newey West chances (5 lags) under 5% after Holm's
          correction over every try of the stage plus the 24 earlier tries.
Noise     for each instrument and time, the labels are shuffled in blocks of 20 days 100 times and every logistic
floor     variant is refitted: the best gain over the past shares under no link at all, against the best seen.
Trade     information, or a check when a 09:45 try passes: the first 30 minute range breakout (stop at the high or
          low, first touch, a minute that touches both is skipped, out at the close; cost 0.053% a round trip in
          India as in nse_ml_study.py, 0.10% on BTC), on all days and in each third of P(trend) - P(come back)
          from the ALL logistic line, thirds from earlier scored days; and a switch: breakout in the top third,
          fade in the bottom third, nothing in the middle.
Stages    "dev" reads to 14 Nov 2024 (already read by earlier studies) and scores 1 Jul 2021 to 14 Nov 2024.
          "new" adds 10 Jul 2025 to 31 Mar 2026 (read before, for other questions, in MODEL_FIX: reused), scores
          from 11 Aug 2025 (warm up after the gap), and only the tries named in CARRY. 18 Nov 2024 to 9 Jul 2025 is
          never read: it is not asked for from any file. BTC's days were all read before by other studies.

Prints counts, rates and scores only: NSE's files are licensed for private research.
Run: python -m engine.day_type_study STAGE OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys
import time
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from .forecasting.evaluation import clean, holm
from .lake import Lake
from .ml import BoostedTrees
from .nextday import har_forecast
from .vol_study import newey_west_chance

INSTRUMENTS = {          # market, symbol, minutes a day, day start in seconds after UTC midnight, cost a round trip
    "NIFTY": ("nse", "NIFTY", 375, 3 * 3600 + 45 * 60, 0.00053),
    "BANKNIFTY": ("nse", "BANKNIFTY", 375, 3 * 3600 + 45 * 60, 0.00053),
    "SENSEX": ("bse", "SENSEX", 375, 3 * 3600 + 45 * 60, 0.00053),
    "BTC": ("binance-perp", "BTCUSDT", 1440, 0, 0.0010),
}
HOURS = "09:15-15:30 Asia/Kolkata"
DEV_SPAN = ("2020-01-01", "2024-11-15")
NEW_SPAN = ("2025-07-10", "2026-04-01")
STAGES = {
    "dev": {"spans": (DEV_SPAN,), "score": (date(2021, 7, 1), date(2024, 11, 14))},
    "new": {"spans": (DEV_SPAN, NEW_SPAN), "score": (date(2025, 8, 11), date(2026, 3, 31))},
}
HELD = (date(2024, 11, 18), date(2025, 7, 9))
TIMES = (0, 30)                               # decision minute: 09:15 and 09:45 (00:00 and 00:30 UTC)
EARLIER_TRIES = 24
REFIT, LEAST, RIDGE = 20, 250, 10.0
SHUFFLES, BLOCK = 100, 20
SIMS, STEPS, SEED = 20000, 10, 11
CARRY: tuple = ()                             # tries carried to stage "new", filled in after the dev run
LEAST_MINUTES = 0.95
TREES = dict(trees=100, depth=2, learning_rate=0.05, min_leaf=20)


# ------------------------------------------------------------------ data
@dataclass
class Days:
    dates: list
    o: np.ndarray            # days x minutes
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    filled: int


def to_days(t: pa.Table, minutes: int, start: int) -> Days:
    """1 minute bars into a days x minutes grid. A missing minute is a flat bar at the last close; a day missing more
    than 5% of its minutes, or its first minute, is left out."""
    if t.num_rows == 0:
        return Days([], *(np.zeros((0, minutes)) for _ in range(4)), 0)
    sec = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    rel = sec - start
    day_no = rel // 86400
    slot = (rel % 86400) // 60
    cols = {k: np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "high", "low", "close")}
    order = np.lexsort((slot, day_no))
    day_no, slot = day_no[order], slot[order]
    cols = {k: v[order] for k, v in cols.items()}
    cut = np.flatnonzero(np.diff(day_no)) + 1
    dates, rows, filled = [], {k: [] for k in cols}, 0
    for a, z in zip(np.r_[0, cut], np.r_[cut, len(day_no)]):
        s = slot[a:z]
        keep = s < minutes
        s = s[keep]
        if len(s) == 0 or s[0] != 0:
            continue
        s, first = np.unique(s, return_index=True)
        if len(s) < LEAST_MINUTES * minutes:
            continue
        grid = {k: np.full(minutes, np.nan) for k in cols}
        for k in cols:
            grid[k][s] = cols[k][a:z][keep][first]
        miss = np.isnan(grid["close"])
        if miss.any():
            filled += 1
            for j in np.flatnonzero(miss):
                for k in cols:
                    grid[k][j] = grid["close"][j - 1]
        dates.append(date(1970, 1, 1) + timedelta(days=int(day_no[a]) + (start // 86400)))
        for k in cols:
            rows[k].append(grid[k])
    return Days(dates, *(np.array(rows[k]) for k in cols), filled)


def _never_held(a: str, b: str) -> None:
    if date.fromisoformat(a) <= HELD[1] and date.fromisoformat(b) > HELD[0]:
        raise SystemExit("the held back window is never read")


def load(lake: Lake, name: str, spans) -> Days:
    market, symbol, minutes, start, _ = INSTRUMENTS[name]
    parts = []
    for a, b in spans:
        _never_held(a, b)
        s, e = f"{a}T00:00:00+00:00", f"{b}T00:00:00+00:00"
        parts.append(lake.read_bars(market, symbol, "1m", s, e, hours=None if market == "binance-perp" else HOURS))
    return to_days(pa.concat_tables([p.select(["ts", "open", "high", "low", "close"]) for p in parts]), minutes, start)


def vix_by_day(lake: Lake, spans) -> tuple[dict, str]:
    """India VIX at each close: stored minute bars, otherwise Groww's daily candles (as day_study.py does)."""
    out = {}
    for a, b in spans:
        _never_held(a, b)
        t = lake.read_bars("nse", "INDIAVIX", "1m", f"{a}T00:00:00+00:00", f"{b}T00:00:00+00:00", hours=HOURS)
        for d, v in zip(t["session_date"].to_pylist(), t["close"].to_pylist()):
            out[d] = float(v)
    if len(out) > 500 * len(spans) or len(out) > 1000:
        return out, "stored minute bars"
    from .groww_history import GrowwApi, _candle_params, _rows
    api, out = GrowwApi.from_env(), {}
    for a, b in spans:
        lo, hi = date.fromisoformat(a), date.fromisoformat(b)
        while lo < hi:
            z = min(lo + timedelta(days=179), hi - timedelta(days=1))
            for r in _rows(api.get("historical/candles", _candle_params("NSE", "CASH", "NSE-INDIAVIX", lo, z, "1day"))):
                if r[4] is not None:
                    out[date.fromisoformat(r[0][:10])] = float(r[4])
            lo = z + timedelta(days=1)
    return out, "Groww daily candles"


def es_overnight(lake: Lake, spans, india_dates: list) -> np.ndarray:
    """ES's log move from the minute before 10:00 UTC on India's previous session to the minute before 03:45 UTC on
    the day (09:14 in India). NaN where either price is missing or the days are more than 5 calendar days apart."""
    closes = {}
    for a, b in spans:
        _never_held(a, b)
        try:
            t = lake.read_bars("cme", "ES_RAW", "1m", f"{a}T00:00:00+00:00", f"{b}T00:00:00+00:00")
        except Exception as e:                                     # not stored: H6 is not run
            print("ES not read:", type(e).__name__)
            return np.full(len(india_dates), np.nan)
        sec = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
        for s, c in zip(sec, t["close"].to_pylist()):
            closes[int(s // 60)] = float(c)
    if not closes:
        return np.full(len(india_dates), np.nan)
    mins = np.array(sorted(closes))
    vals = np.array([closes[m] for m in mins])

    def at(minute: int) -> float:
        i = np.searchsorted(mins, minute, side="right") - 1
        return vals[i] if i >= 0 and minute - mins[i] <= 30 else math.nan

    out = np.full(len(india_dates), np.nan)
    for i in range(1, len(india_dates)):
        d0, d1 = india_dates[i - 1], india_dates[i]
        if (d1 - d0).days > 5:
            continue
        m0 = (d0 - date(1970, 1, 1)).days * 1440 + 10 * 60 - 1
        m1 = (d1 - date(1970, 1, 1)).days * 1440 + 3 * 60 + 44
        a, b = at(m0), at(m1)
        if a > 0 and b > 0:
            out[i] = math.log(b / a)
    return out


def _parquet(lake: Lake, key: str, columns: list[str], filters: list) -> list[dict]:
    data = lake.store.get(key)
    if data is None:
        return []
    return pq.read_table(io.BytesIO(data), columns=columns, filters=filters).to_pylist()


def options_by_day(lake: Lake, symbol: str, spans) -> tuple[dict, dict]:
    """(F&O rows by session for `symbol`, Client index option position by session). Only the spans are asked for."""
    fo, people = {}, {}
    cols = ["session_date", "instrument", "symbol", "expiry", "option_type", "strike", "close", "settle", "open_interest"]
    pcols = ["session_date", "client_type", "option_index_call_long", "option_index_call_short",
             "option_index_put_long", "option_index_put_short"]
    for a, b in spans:
        _never_held(a, b)
        lo, hi = date.fromisoformat(a), date.fromisoformat(b) - timedelta(days=1)
        span = [("session_date", ">=", lo), ("session_date", "<=", hi)]
        for year in range(lo.year, hi.year + 1):
            for r in _parquet(lake, f"nse/fo_index/year={year}/data.parquet", cols, span + [("symbol", "=", symbol)]):
                d = fo.setdefault(r["session_date"], {"fut": {}, "opt": []})
                if r["instrument"] == "future":
                    if r["close"]:
                        d["fut"][r["expiry"]] = r["close"]
                elif r["option_type"] in ("CE", "PE") and r["strike"] and (r["open_interest"] or 0) > 0:
                    d["opt"].append((r["expiry"], r["option_type"] == "CE", r["strike"], r["settle"] or r["close"] or 0.0,
                                     r["open_interest"]))
        for r in _parquet(lake, "nse/participant/data.parquet", pcols, span + [("report", "=", "oi")]):
            if r["client_type"] == "CLIENT":
                people[r["session_date"]] = r
    return fo, people


# ------------------------------------------------------------------ the label and the random walk
def efficiency(start: np.ndarray, h: np.ndarray, l: np.ndarray, end: np.ndarray) -> np.ndarray:
    top, bottom = np.maximum(h, start), np.minimum(l, start)
    return np.abs(end - start) / np.maximum(top - bottom, 1e-12)


def variance_ratio(x: np.ndarray, q: int) -> float:
    """Lo and MacKinlay's overlapping q period variance ratio of the moves x, mean taken as zero."""
    if len(x) < 2 * q:
        return math.nan
    s = np.convolve(x, np.ones(q), "valid")
    v1 = float(np.mean(x * x))
    return float(np.mean(s * s)) / (q * v1) if v1 > 0 else math.nan


def random_walk(minutes: int, sims: int = SIMS, steps: int = STEPS, seed: int = SEED) -> dict:
    rng = np.random.default_rng(seed)
    er, rng_size = [], []
    for k in range(0, sims, 500):
        x = np.cumsum(rng.standard_normal((min(500, sims - k), minutes * steps)), axis=1)
        x = np.concatenate([np.zeros((len(x), 1)), x], axis=1)
        top, bottom = x.max(axis=1), x.min(axis=1)
        er.append(np.abs(x[:, -1]) / (top - bottom))
        rng_size.append(top - bottom)
    er, size = np.concatenate(er), np.concatenate(rng_size)
    q1, q2 = np.quantile(er, [1 / 3, 2 / 3])
    return {"cuts": (float(q1), float(q2)), "mean": float(er.mean()), "rank_link": _spearman(er, size)}


def _spearman(a: np.ndarray, b: np.ndarray) -> float:
    ok = np.isfinite(a) & np.isfinite(b)
    ra, rb = np.argsort(np.argsort(a[ok])), np.argsort(np.argsort(b[ok]))
    return float(np.corrcoef(ra, rb)[0, 1]) if ok.sum() > 2 else math.nan


def _two_sided(x: np.ndarray) -> float:
    return float(min(1.0, 2 * min(newey_west_chance(x), newey_west_chance(-x)))) if len(x) > 30 else math.nan


def classes(er: np.ndarray, cuts) -> np.ndarray:
    y = np.where(er < cuts[0], 0, np.where(er < cuts[1], 1, 2)).astype(float)
    y[~np.isfinite(er)] = np.nan
    return y


# ------------------------------------------------------------------ what each day did
def shapes(d: Days) -> dict:
    n, m = d.c.shape
    o, c = d.o[:, 0], d.c[:, -1]
    lc = np.log(d.c)
    r1 = np.diff(np.concatenate([np.log(d.o[:, :1]), lc], axis=1), axis=1)     # 1 minute moves, first from the open
    r5 = np.diff(np.concatenate([np.log(d.o[:, :1]), lc[:, 4::5]], axis=1), axis=1)
    out = {"open": o, "close": c, "high": d.h.max(axis=1), "low": d.l.min(axis=1)}
    out["rv"] = (r5 ** 2).sum(axis=1)
    out["rv30"] = (r1[:, :30] ** 2).sum(axis=1)
    out["er_day"] = efficiency(o, out["high"], out["low"], c)
    out["vr_day"] = np.array([variance_ratio(r5[i], 6) for i in range(n)])
    for t in TIMES:
        p = o if t == 0 else d.c[:, t - 1]
        out[f"er{t}"] = efficiency(p, d.h[:, t:].max(axis=1), d.l[:, t:].min(axis=1), c)
        out[f"vr{t}"] = np.array([variance_ratio(r5[i, t // 5:], 6) for i in range(n)])
    h30, l30, p30 = d.h[:, :30].max(axis=1), d.l[:, :30].min(axis=1), d.c[:, 29]
    out |= {"er_first": efficiency(o, h30, l30, p30), "range_first": np.log(h30 / l30),
            "vr_first": np.array([variance_ratio(r1[i, :30], 5) for i in range(n)]),
            "dir_first": np.sign(p30 - o), "h30": h30, "l30": l30, "p30": p30}
    return out


def lag(x: np.ndarray, k: int = 1) -> np.ndarray:
    out = np.full(len(x), np.nan)
    out[k:] = x[:-k]
    return out


def trailing_rank(x: np.ndarray, w: int = 250) -> np.ndarray:
    """Share of the last w earlier values below x[t]."""
    out = np.full(len(x), np.nan)
    for t in range(60, len(x)):
        past = x[max(0, t - w):t]
        past = past[np.isfinite(past)]
        if len(past) >= 60 and np.isfinite(x[t]):
            out[t] = float((past < x[t]).mean())
    return out


def trailing_median(x: np.ndarray, w: int = 250) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(60, len(x)):
        past = x[max(0, t - w):t]
        past = past[np.isfinite(past)]
        if len(past) >= 60:
            out[t] = float(np.median(past))
    return out


def trailing_std(x: np.ndarray, w: int = 60) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(30, len(x)):
        past = x[max(0, t - w):t]
        past = past[np.isfinite(past)]
        if len(past) >= 30:
            out[t] = float(past.std())
    return out


def kalman_level(y: np.ndarray, warm: int = 250) -> np.ndarray:
    """One step ahead local level of y (index t uses y up to t-1). Noise variances by the method of moments on the
    first `warm` values' differences: var = q + 2r, lag one covariance = -r."""
    out = np.full(len(y), np.nan)
    first = y[:warm][np.isfinite(y[:warm])]
    if len(first) < 60:
        return out
    dy = np.diff(first)
    g0, g1 = float(np.var(dy)), float(np.mean((dy[1:] - dy.mean()) * (dy[:-1] - dy.mean())))
    r = max(-g1, 1e-6)
    q = max(g0 - 2 * r, 1e-6)
    x, p = float(first.mean()), float(first.var())
    for t in range(len(y)):
        out[t] = x
        p += q
        if np.isfinite(y[t]):
            k = p / (p + r)
            x += k * (y[t] - x)
            p *= 1 - k
    return out


def ewma_past(x: np.ndarray, span: int = 10) -> np.ndarray:
    a, out, level = 2 / (span + 1), np.full(len(x), np.nan), math.nan
    for t in range(len(x)):
        out[t] = level
        if np.isfinite(x[t]):
            level = x[t] if not np.isfinite(level) else level + a * (x[t] - level)
    return out


def norm_cdf(z):
    return 0.5 * (1 + np.vectorize(math.erf)(np.asarray(z) / math.sqrt(2)))


def black76(f, k, t, v, call):
    sd = v * np.sqrt(t)
    d1 = (np.log(f / k) + 0.5 * sd * sd) / sd
    d2 = d1 - sd
    cp = f * norm_cdf(d1) - k * norm_cdf(d2)
    return np.where(call, cp, cp - f + k), d1


def implied_vol(f, k, t, price, call) -> np.ndarray:
    lo, hi = np.full(len(k), 0.01), np.full(len(k), 3.0)
    for _ in range(40):
        mid = (lo + hi) / 2
        p, _ = black76(f, k, t, mid, call)
        hi = np.where(p > price, mid, hi)
        lo = np.where(p > price, lo, mid)
    v = (lo + hi) / 2
    intrinsic = np.where(call, np.maximum(f - k, 0), np.maximum(k - f, 0))
    return np.where((price > intrinsic + 1e-9) & (v > 0.011) & (v < 2.99), v, np.nan)


def option_features(dates: list, fo: dict, people: dict, sigma_day: np.ndarray) -> dict:
    """From the previous session's files: gamma near the future, distance to the biggest strike, expiry today,
    Client net long share of index options."""
    n = len(dates)
    gam, pin, exp_day, client = (np.full(n, np.nan) for _ in range(4))
    for i in range(1, n):
        prev, today = dates[i - 1], dates[i]
        if (today - prev).days > 5 or prev not in fo:
            continue
        day = fo[prev]
        futs = sorted(e for e in day["fut"] if e >= today)
        exps = sorted({o[0] for o in day["opt"] if o[0] >= today})
        if not futs or not exps:
            continue
        f, e = day["fut"][futs[0]], exps[0]
        opts = [o for o in day["opt"] if o[0] == e and o[3] > 0]
        if len(opts) < 10:
            continue
        call = np.array([o[1] for o in opts])
        k = np.array([o[2] for o in opts], dtype=float)
        price = np.array([o[3] for o in opts], dtype=float)
        oi = np.array([o[4] for o in opts], dtype=float)
        t = max((e - prev).days, 0.25) / 365.0
        v = implied_vol(np.full(len(k), f), k, t, price, call)
        ok = np.isfinite(v)
        if ok.sum() < 10:
            continue
        _, d1 = black76(f, k[ok], t, v[ok], call[ok])
        g = np.exp(-0.5 * d1 * d1) / math.sqrt(2 * math.pi) / (f * v[ok] * math.sqrt(t))
        gam[i] = float(np.sum(oi[ok] * g) * f * f * 0.01)
        strikes = {}
        for kk, o in zip(k, oi):
            strikes[kk] = strikes.get(kk, 0.0) + o
        big = max(strikes, key=strikes.get)
        if np.isfinite(sigma_day[i]) and sigma_day[i] > 0:
            pin[i] = abs(math.log(f / big)) / sigma_day[i]
        exp_day[i] = float(e == today)
        p = people.get(prev)
        if p:
            lo = (p["option_index_call_long"] or 0) + (p["option_index_put_long"] or 0)
            sh = (p["option_index_call_short"] or 0) + (p["option_index_put_short"] or 0)
            if lo + sh > 0:
                client[i] = (lo - sh) / (lo + sh)
    rel = np.log(gam) - np.log(trailing_median(gam))
    return {"gamma": rel, "pin": pin, "expiry": exp_day, "client": client, "client_x_gamma": client * rel}


def build(d: Days, s: dict, name: str, vix: dict | None, es: np.ndarray | None, opt: dict | None) -> dict:
    """Every feature, known at its decision time, by hypothesis and time."""
    n = len(d.dates)
    india = name != "BTC"
    var = np.maximum(s["rv"], 1e-12)
    har = har_forecast(var)[:n]                                    # index t: from days before t
    sigma = np.sqrt(har)
    share30 = np.full(n, np.nan)
    ratio = s["rv30"] / var
    for t in range(60, n):
        share30[t] = float(np.nanmean(ratio[max(0, t - 250):t]))
    exp30 = np.sqrt(har * share30)
    gap = np.full(n, np.nan)
    if india:
        gap[1:] = np.log(s["open"][1:] / s["close"][:-1])
        far = np.array([0] + [(d.dates[i] - d.dates[i - 1]).days for i in range(1, n)]) > 5
        gap[far] = np.nan
    rng = np.log(s["high"] / s["low"])
    nr = lag(rng) / np.array([np.mean(rng[max(0, t - 8):t - 1]) if t >= 8 else np.nan for t in range(n)])
    nr7 = np.array([float(rng[t - 1] <= rng[t - 7:t].min()) if t >= 7 else np.nan for t in range(n)])
    f = {}
    early = {"er_first": s["er_first"], "range_first": np.log(s["range_first"] / exp30),
             "vr_first": np.log(np.maximum(s["vr_first"], 1e-3))}
    f["H1"] = {30: early}
    if india:
        v = np.array([vix.get(x, np.nan) for x in d.dates]) if vix else np.full(n, np.nan)
        implied = lag(v) / 100 / math.sqrt(252)
        h2 = {"gap_size": np.abs(gap) / sigma, "vix_vs_har": np.log(implied / sigma)}
        f["H2"] = {0: h2, 30: h2 | {"gap_agree": np.sign(gap) * s["dir_first"]}}
    h3 = {"range_vs_7": np.log(nr), "nr7": nr7, "er_yesterday": lag(s["er_day"]), "har_rank": trailing_rank(har)}
    f["H3"] = {0: h3, 30: h3}
    # both are worked out before day t's own value is seen: index t uses whole days up to t - 1
    h4 = {"vr_level": kalman_level(np.log(np.maximum(s["vr_day"], 1e-3))), "er_average": ewma_past(s["er_day"])}
    f["H4"] = {0: h4, 30: h4}
    if opt is not None:
        f["H5"] = {0: opt, 30: opt}
    if india and es is not None and np.isfinite(es).sum() > 250:
        z = es / trailing_std(es)
        h6 = {"es_size": np.abs(z), "es_gap": z * np.sign(gap)}
        f["H6"] = {0: h6, 30: h6 | {"es_first": z * s["dir_first"]}}
    wd = np.array([x.weekday() for x in d.dates])
    days = range(5) if india else range(7)
    h7 = {f"weekday_{k}": (wd == k).astype(float) for k in list(days)[:-1]}
    f["H7"] = {0: h7, 30: h7}
    for t in TIMES:
        allf = {}
        for h, by_time in f.items():
            allf |= {f"{h}:{k}": v for k, v in by_time.get(t, {}).items()}
        f.setdefault("ALL", {})[t] = allf
        f.setdefault("TREES", {})[t] = allf
    return {"features": f, "sigma": sigma, "gap": gap}


# ------------------------------------------------------------------ models
def softmax_fit(X: np.ndarray, y: np.ndarray, ridge: float = RIDGE, k: int = 3, iters: int = 25):
    """Multinomial logistic line by Newton steps, class 0 as reference, ridge on the standardised slopes."""
    mu, sd = X.mean(axis=0), X.std(axis=0)
    sd = np.where(sd > 0, sd, 1.0)
    Z = np.column_stack([np.ones(len(X)), (X - mu) / sd])
    p = Z.shape[1]
    W = np.zeros((p, k - 1))
    Y = np.stack([(y == j).astype(float) for j in range(1, k)], axis=1)
    pen = np.full(p, ridge)
    pen[0] = 1e-6
    for _ in range(iters):
        eta = np.column_stack([np.zeros(len(Z)), Z @ W])
        eta -= eta.max(axis=1, keepdims=True)
        P = np.exp(eta)
        P /= P.sum(axis=1, keepdims=True)
        Pk = P[:, 1:]
        g = (Z.T @ (Pk - Y)).T.reshape(-1) + (pen[None, :] * W.T).reshape(-1)
        H = np.zeros(((k - 1) * p, (k - 1) * p))
        for a in range(k - 1):
            for b in range(k - 1):
                w = Pk[:, a] * ((a == b) - Pk[:, b])
                H[a * p:(a + 1) * p, b * p:(b + 1) * p] = (Z * w[:, None]).T @ Z
        H += np.diag(np.tile(pen, k - 1))
        step = np.linalg.solve(H, g)
        W -= step.reshape(k - 1, p).T
        if np.abs(step).max() < 1e-7:
            break
    return mu, sd, W


def softmax_predict(model, X: np.ndarray) -> np.ndarray:
    mu, sd, W = model
    Z = np.column_stack([np.ones(len(X)), (X - mu) / sd])
    eta = np.column_stack([np.zeros(len(Z)), Z @ W])
    eta -= eta.max(axis=1, keepdims=True)
    P = np.exp(eta)
    return P / P.sum(axis=1, keepdims=True)


def trees_fit(X, y):
    return (BoostedTrees(X, (y >= 1).astype(float), **TREES), BoostedTrees(X, (y >= 2).astype(float), **TREES))


def trees_predict(model, X):
    p1, p2 = model[0].predict(X), model[1].predict(X)
    p2 = np.minimum(p2, p1)
    P = np.column_stack([1 - p1, p1 - p2, p2])
    P = np.maximum(P, 0.01)
    return P / P.sum(axis=1, keepdims=True)


def walk_forward(X: np.ndarray, y: np.ndarray, kind: str, start: int) -> np.ndarray:
    """Chances for every day from `start` on, each from a fit on earlier days with a label and every input."""
    n = len(y)
    out = np.full((n, 3), np.nan)
    ok = np.isfinite(y) & np.isfinite(X).all(axis=1)
    fit = predict = None
    if kind == "line":
        fit, predict = softmax_fit, softmax_predict
    else:
        fit, predict = trees_fit, trees_predict
    known = np.isfinite(X).all(axis=1)
    for a in range(start, n, REFIT):
        use = ok[:a]
        if use.sum() < LEAST:
            continue
        model = fit(X[:a][use], y[:a][use])
        rows = np.arange(a, min(a + REFIT, n))
        rows = rows[known[rows]]
        if len(rows):
            out[rows] = predict(model, X[rows])
    return out


def past_shares(y: np.ndarray, start: int) -> np.ndarray:
    out = np.full((len(y), 3), np.nan)
    for t in range(start, len(y)):
        past = y[:t][np.isfinite(y[:t])]
        if len(past) >= LEAST:
            out[t] = [(np.sum(past == j) + 1) / (len(past) + 3) for j in range(3)]
    return out


def table_rule(key: np.ndarray, y: np.ndarray, start: int) -> np.ndarray:
    """Class shares among earlier days with the same key (0, 1, 2), with one day of each class added."""
    out = np.full((len(y), 3), np.nan)
    for t in range(start, len(y)):
        if not np.isfinite(key[t]):
            continue
        past = np.isfinite(y[:t]) & (key[:t] == key[t])
        if np.isfinite(y[:t]).sum() >= LEAST:
            yy = y[:t][past]
            out[t] = [(np.sum(yy == j) + 1) / (len(yy) + 3) for j in range(3)]
    return out


def past_thirds(x: np.ndarray) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(60, len(x)):
        past = x[:t][np.isfinite(x[:t])]
        if len(past) >= 60 and np.isfinite(x[t]):
            a, b = np.quantile(past, [1 / 3, 2 / 3])
            out[t] = 0.0 if x[t] < a else (1.0 if x[t] < b else 2.0)
    return out


def log_loss(P: np.ndarray, y: np.ndarray) -> np.ndarray:
    out = np.full(len(y), np.nan)
    ok = np.isfinite(y) & np.isfinite(P).all(axis=1)
    out[ok] = -np.log(np.clip(P[ok, y[ok].astype(int)], 1e-9, 1))
    return out


def compare(P: np.ndarray, rivals: dict, y: np.ndarray, scored: np.ndarray) -> dict:
    lp = log_loss(P, y)
    use = scored & np.isfinite(lp)
    for R in rivals.values():
        use &= np.isfinite(log_loss(R, y))
    idx = np.flatnonzero(use)
    out = {"days": int(len(idx))}
    if len(idx) < 60:
        return out | {"chance": 1.0, "beats all": False}
    half = len(idx) // 2
    chances, beats = [], True
    for name, R in rivals.items():
        g = log_loss(R, y)[idx] - lp[idx]
        c = newey_west_chance(g)
        out[name] = {"gain": float(g.mean()), "first half": float(g[:half].mean()), "second half": float(g[half:].mean()),
                     "chance": c}
        chances.append(c)
        beats &= g.mean() > 0
    first = next(iter(rivals))
    beats &= out[first]["first half"] > 0 and out[first]["second half"] > 0
    out["chance"], out["beats all"] = max(chances), bool(beats)
    out["model loss"] = float(lp[idx].mean())
    pt = P[idx, 2]
    out["calibration, trend"] = _calibration(pt, (y[idx] == 2).astype(float))
    out["calibration, come back"] = _calibration(P[idx, 0], (y[idx] == 0).astype(float))
    return out


def _calibration(p: np.ndarray, hit: np.ndarray) -> list:
    edges = np.quantile(p, [1 / 3, 2 / 3])
    g = np.where(p < edges[0], 0, np.where(p < edges[1], 1, 2))
    return [{"said": float(p[g == k].mean()), "happened": float(hit[g == k].mean()), "days": int((g == k).sum())}
            for k in range(3) if (g == k).any()]


# ------------------------------------------------------------------ the breakout check
def breakout(d: Days, s: dict, cost: float) -> tuple[np.ndarray, int]:
    """Per day: +1 long or -1 short return of the first 30 minute range breakout held to the close, NaN if no
    touch, and the count of days skipped because one minute touched both sides."""
    n, m = d.c.shape
    out, skipped = np.full(n, np.nan), 0
    for i in range(n):
        hi, lo = s["h30"][i], s["l30"][i]
        up = d.h[i, 30:] >= hi
        dn = d.l[i, 30:] <= lo
        a = np.flatnonzero(up | dn)
        if len(a) == 0:
            continue
        j = a[0]
        if up[j] and dn[j]:
            skipped += 1
            continue
        if up[j]:
            fill = max(hi, d.o[i, 30 + j])
            out[i] = (s["close"][i] - fill) / fill - cost
        else:
            fill = min(lo, d.o[i, 30 + j])
            out[i] = (fill - s["close"][i]) / fill - cost
    return out, skipped


def metrics(pnl: np.ndarray, per_year: int) -> dict:
    """pnl: one value per day looked at, NaN where no trade was taken."""
    days = len(pnl)
    taken = pnl[np.isfinite(pnl)]
    daily = np.where(np.isfinite(pnl), pnl, 0.0)
    if len(taken) == 0:
        return {"total trades": 0}
    wins, losses = taken[taken > 0].sum(), -taken[taken < 0].sum()
    eq = np.cumsum(daily)
    dd = float(np.max(np.maximum.accumulate(np.r_[0, eq]) - np.r_[0, eq]))
    sd = daily.std()
    return {"total trades": int(len(taken)), "win rate": float((taken > 0).mean()),
            "profit factor": float(wins / losses) if losses > 0 else None,
            "sharpe": float(daily.mean() / sd * math.sqrt(per_year)) if sd > 0 else None,
            "return %": float(100 * daily.sum()), "max drawdown %": float(100 * dd),
            "trades per day": float(len(taken) / max(days, 1))}


# ------------------------------------------------------------------ one instrument
def run_one(d: Days, name: str, stage: str, extras: dict, shuffles: int = SHUFFLES) -> dict:
    s = shapes(d)
    n = len(d.dates)
    lo, hi = STAGES[stage]["score"]
    scored = np.array([lo <= x <= hi for x in d.dates])
    if stage == "new":
        scored &= np.array([x > HELD[1] for x in d.dates])
    start = int(np.argmax(scored)) if scored.any() else n
    built = build(d, s, name, extras.get("vix"), extras.get("es"), extras.get("options"))
    minutes = INSTRUMENTS[name][2]
    res = {"days read": n, "days with a filled minute": d.filled, "scored days": int(scored.sum()),
           "first scored": str(d.dates[start]) if start < n else None, "last scored": str(d.dates[np.flatnonzero(scored)[-1]]) if scored.any() else None}
    for t in TIMES:
        rw = random_walk(minutes - t)
        y = classes(s[f"er{t}"], rw["cuts"])
        sc = scored & np.isfinite(y)
        yy = y[sc]
        shares = [float((yy == j).mean()) for j in range(3)]
        chi = float(sum((np.sum(yy == j) - len(yy) / 3) ** 2 / (len(yy) / 3) for j in range(3)))
        lvr = np.log(np.maximum(s[f"vr{t}"][sc], 1e-3))
        size = np.log(s["high"] / s["low"])[sc] / built["sigma"][sc]
        years = {}
        for yr in sorted({x.year for x, k in zip(d.dates, sc) if k}):
            m = sc & np.array([x.year == yr for x in d.dates])
            years[yr] = [float((y[m] == j).mean()) for j in range(3)] + [int(m.sum())]
        er = s[f"er{t}"]
        res[f"{t} shape"] = {
            "random walk cuts": rw["cuts"], "come back, middle, trend shares": shares,
            "chi square (2 df, 5.99 is the 5% point)": chi, "ER mean": float(er[sc].mean()),
            "random walk ER mean": rw["mean"],
            "mean log variance ratio": float(np.nanmean(lvr)),
            "its chance against 0, two sided": _two_sided(lvr[np.isfinite(lvr)]),
            "ER to size rank link": _spearman(er[sc], size), "random walk ER to size rank link": rw["rank_link"],
            "ER day to day rank link": _spearman(er[sc][1:], er[sc][:-1]), "shares by year": years}
        base = past_shares(y, start)
        if t == 0:
            key = lag(classes(s["er0"], rw["cuts"]))
        else:
            key = past_thirds(s["er_first"])
        rule = table_rule(key, y, start)
        rivals = {"past shares": base, "simple rule": rule}
        tries, preds = {}, {}
        for h, by_time in built["features"].items():
            cols = by_time.get(t)
            if not cols:
                continue
            X = np.column_stack(list(cols.values()))
            kind = "trees" if h == "TREES" else "line"
            P = walk_forward(X, y, kind, start)
            preds[h] = P
            tries[h] = compare(P, rivals, y, scored) | {"inputs": list(cols)}
        res[f"{t} tries"] = tries
        if shuffles:
            res[f"{t} noise floor"] = noise_floor(built, t, y, start, scored, rivals, tries, shuffles)
        if t == 30 and "ALL" in preds:
            res["30 breakout"] = trade_check(d, s, preds["ALL"], scored, name, start)
    return res


def noise_floor(built, t, y, start, scored, rivals, tries, shuffles) -> dict:
    rng = np.random.default_rng(SEED + t)
    n = len(y)
    blocks = [np.arange(a, min(a + BLOCK, n)) for a in range(0, n, BLOCK)]
    best = []
    for _ in range(shuffles):
        order = np.concatenate([blocks[i] for i in rng.permutation(len(blocks))])[:n]
        ys = y[order]
        base = past_shares(ys, start)
        top = -np.inf
        for h, by_time in built["features"].items():
            cols = by_time.get(t)
            if not cols or h == "TREES":
                continue
            P = walk_forward(np.column_stack(list(cols.values())), ys, "line", start)
            lp, lb = log_loss(P, ys), log_loss(base, ys)
            ok = scored & np.isfinite(lp) & np.isfinite(lb)
            if ok.sum() >= 60:
                top = max(top, float((lb[ok] - lp[ok]).mean()))
        best.append(top)
    best = np.array(best)
    seen = max((v.get("past shares", {}).get("gain", -np.inf) for k, v in tries.items() if k != "TREES"), default=-np.inf)
    return {"shuffles": shuffles, "best gain seen": seen, "null median": float(np.median(best)),
            "null 95%": float(np.quantile(best, 0.95)), "null 99%": float(np.quantile(best, 0.99)),
            "share of shuffles at or above": float((best >= seen).mean())}


def trade_check(d, s, P, scored, name, start) -> dict:
    cost = INSTRUMENTS[name][4]
    per_year = 365 if name == "BTC" else 252
    pnl, skipped = breakout(d, s, cost)
    score = P[:, 2] - P[:, 0]
    third = np.full(len(score), np.nan)
    idx = np.flatnonzero(scored & np.isfinite(score))
    for k, i in enumerate(idx):
        past = score[idx[:k]]
        if k >= 60:
            a, b = np.quantile(past, [1 / 3, 2 / 3])
            third[i] = 0 if score[i] < a else (1 if score[i] < b else 2)
    use = np.isfinite(third)
    p, th = pnl[use], third[use]
    out = {"days": int(use.sum()), "skipped, both sides in one minute": skipped,
           "breakout, all these days": metrics(p, per_year)}
    names = ("come back third", "middle third", "trend third")
    for k in range(3):
        out[f"breakout, {names[k]}"] = metrics(p[th == k], per_year)
    fade = np.where(np.isfinite(p), -(p + cost) - cost, np.nan)       # the opposite side, its own cost
    switch = np.where(th == 2, p, np.where(th == 0, fade, np.nan))
    out["switch: breakout in the trend third, fade in the come back third"] = metrics(switch, per_year)
    return out


# ------------------------------------------------------------------ the whole study
def correct(results: dict, stage: str) -> dict:
    keys, ps = [], []
    for name, r in results.items():
        for t in TIMES:
            for h, v in r.get(f"{t} tries", {}).items():
                if stage == "new" and f"{name}:{t}:{h}" not in CARRY:
                    continue
                keys.append(f"{name}:{t}:{h}")
                ps.append(v.get("chance", 1.0))
    extra = EARLIER_TRIES if stage == "dev" else 0
    adj = holm(ps + [1.0] * extra)[:len(ps)]
    out = {"tries": len(ps), "earlier tries counted": extra, "passed": []}
    for k, p in zip(keys, adj):
        name, t, h = k.split(":")
        v = results[name][f"{t} tries"][h]
        v["after correction"] = p
        v["pass"] = bool(v.get("beats all") and p < 0.05)
        if v["pass"]:
            out["passed"].append(k)
    return out


def main(argv: list[str]) -> None:
    stage, path = argv[1], argv[2]
    if stage not in STAGES:
        raise SystemExit(f"stage is one of {', '.join(STAGES)}")
    if stage == "new" and not CARRY:
        raise SystemExit("nothing carried: stage new is not run")
    lake = Lake.from_env()
    spans = STAGES[stage]["spans"]
    results, began = {}, time.time()
    vix, vix_source = vix_by_day(lake, spans)
    print("India VIX days:", len(vix), vix_source)
    for name in INSTRUMENTS:
        d = load(lake, name, spans)
        print(name, "days", len(d.dates), "filled", d.filled, f"{time.time() - began:.0f}s")
        extras = {}
        if name != "BTC":
            extras["vix"] = vix
            extras["es"] = es_overnight(lake, spans, d.dates)
        if name in ("NIFTY", "BANKNIFTY"):
            fo, people = options_by_day(lake, name, spans)
            print(name, "F&O sessions", len(fo), "participant sessions", len(people))
            if len(fo) > 250:
                s = shapes(d)
                sigma = np.sqrt(har_forecast(np.maximum(s["rv"], 1e-12))[:len(d.dates)])
                extras["options"] = option_features(d.dates, fo, people, sigma)
        results[name] = run_one(d, name, stage, extras, SHUFFLES if stage == "dev" else 0)
        print(name, "done", f"{time.time() - began:.0f}s")
    summary = correct(results, stage)
    out = clean({"stage": stage, "summary": summary, "India VIX from": vix_source, "results": results})
    with open(path, "w") as fh:
        json.dump(out, fh, indent=1)
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv)
