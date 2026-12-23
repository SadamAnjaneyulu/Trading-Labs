"""The next 15 minutes: will Nifty end higher, and will the move be one way or back and forth?

Asked at every 5 minute close from 09:30 to 15:00. Rules written before the first run on real data.

Up            The price 15 minutes later is above the price now. Exact ties are left out.
Directional   The net move over those 15 minutes is at least half of their high to low range (TREND in
              day_study.py, the line the 09:15 study used for a trend day). Otherwise range.
Say           A ridge logistic regression (day_study.logistic) on the fixed list in NAMES, all known at that time,
              fitted on earlier days only and refitted every 20 days.
Base          How often it happened at the same time of day on earlier days. It uses nothing about today.
Score         Brier, lower is better. One number a day: the average over the times of Base's score less Say's.
Pass          For each of the two questions on its own: on NIFTY that number is above zero with a one sided,
              Newey-West chance of luck below 0.025 (two questions share 0.05), above zero in both halves of the
              days, and above zero on BANKNIFTY and SENSEX too.
If Up passes  A spot index lags its own stocks, which can look like a forecast. It is then not believed until it also
              holds with the 15 minutes started 5 minutes later.

Data as day_study.py: 2020-01 up to 2024-11-14. The held back days are not read. Writes nothing to the lake.
Run: python -m engine.next15_study OUTPUT.json
"""
from __future__ import annotations

import json
import sys
from datetime import date

import numpy as np

from . import day_study as ds
from .lake import Lake
from .vol_study import _clean, newey_west_chance

AHEAD = 3                                       # 5 minute bars in 15 minutes
TIMES = tuple(range(3, 70))                     # bars already closed: 09:30 to 15:00
QUESTIONS = ("up", "directional")
NAMES = ("last 5 minutes' move", "last 15 minutes' move", "last hour's move", "move from the open",
         "place in today's range", "one way-ness of the last 15 minutes", "one way-ness of the day so far",
         "size of the last 15 minutes", "how hot the day is running", "time of day", "time of day squared",
         "gap", "India VIX", "yesterday's move")


def table(d: ds.Days, vix_by_day: dict[date, float], delay: int = 0, morning: dict | None = None,
          known_days: np.ndarray | None = None) -> dict:
    """For every day and time: what was known, what then happened, and how often it had happened before.
    `delay` starts the 15 minutes that many bars after what was known. The live reading passes its own 09:15
    forecast and the days that may be averaged over; the study leaves both out."""
    s = ds.shape(d)
    vix = np.array([vix_by_day.get(x, np.nan) for x in d.dates])
    m = morning or ds.morning(d, s, vix)
    sigma = np.sqrt(m["model"])
    price = np.column_stack([s["open"], d.c])                   # price[:, k] is the price after k bars
    moves = np.diff(np.log(price), axis=1)
    full = d.bars == ds.BARS_A_DAY
    past = full if known_days is None else full & known_days
    yesterday = ds.lag(np.log(s["close"] / ds.lag(s["close"])))
    shape = (d.n, len(TIMES))
    X = np.full(shape + (len(NAMES) + 1,), np.nan)
    y = {q: np.full(shape, np.nan) for q in QUESTIONS}
    base = {q: np.full(shape, np.nan) for q in QUESTIONS}
    for i, k in enumerate(TIMES):
        now = price[:, k]
        last15 = np.log(now / price[:, k - 3])
        usual15 = np.sqrt(ds.past_share_of_mean(np.where(past, last15, 0) ** 2, past & np.isfinite(last15)))
        so_far = np.maximum(np.nansum(moves[:, :k] ** 2, axis=1), 1e-12)
        usual_so_far = m["model"] * ds.past_share_of_mean(np.where(past, so_far / m["model"], 0), past & np.isfinite(m["model"]))
        top, bottom = np.nanmax(d.h[:, :k], axis=1), np.nanmin(d.l[:, :k], axis=1)
        width = np.maximum(top - bottom, 1e-9)
        top15, bottom15 = d.h[:, k - 3:k].max(axis=1), d.l[:, k - 3:k].min(axis=1)
        X[:, i] = np.column_stack([
            np.ones(d.n), np.log(now / price[:, k - 1]) / usual15, last15 / usual15,
            np.log(now / price[:, max(k - 12, 0)]) / usual15, np.log(now / s["open"]) / sigma,
            (now - bottom) / width - 0.5, np.abs(now - price[:, k - 3]) / np.maximum(top15 - bottom15, 1e-9),
            np.abs(now - s["open"]) / width, np.abs(last15) / usual15, np.log(so_far / usual_so_far),
            np.full(d.n, k / ds.BARS_A_DAY), np.full(d.n, (k / ds.BARS_A_DAY) ** 2), m["gap"] / sigma,
            np.log(m["vix"]), yesterday / sigma])

        start, after = price[:, k + delay], k + delay
        end = price[:, after + AHEAD]
        hi, lo = d.h[:, after:after + AHEAD].max(axis=1), d.l[:, after:after + AHEAD].min(axis=1)
        y["up"][:, i] = np.where(full & (end != start), end > start, np.nan)
        y["directional"][:, i] = np.where(full, np.abs(end - start) / np.maximum(hi - lo, 1e-9) >= ds.TREND, np.nan)
        for q in QUESTIONS:
            known = np.isfinite(y[q][:, i]) & past
            base[q][:, i] = ds.past_share_of_mean(np.where(known, y[q][:, i], 0), known)
    X[~full] = np.nan
    return {"X": X, "y": y, "base": base}


def fit(A: np.ndarray, b: np.ndarray) -> tuple:
    """A ridge logistic regression on standardised inputs. The first column is the constant."""
    mean, sd = A.mean(axis=0), np.where(A.std(axis=0) > 0, A.std(axis=0), 1.0)
    mean[0], sd[0] = 0.0, 1.0                            # the constant stays a constant
    return ds.logistic((A - mean) / sd, b), mean, sd


def chance(fitted: tuple, X: np.ndarray) -> np.ndarray:
    beta, mean, sd = fitted
    return 1 / (1 + np.exp(-np.clip((X - mean) / sd @ beta, -30, 30)))


def walk(X: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Each day's chances from a fit on earlier days only."""
    out = np.full(y.shape, np.nan)
    ok = np.isfinite(X).all(axis=2)
    use = ok & np.isfinite(y)
    days_before = np.r_[0, np.cumsum(use.any(axis=1))][:-1]
    fitted = None
    for t in range(len(y)):
        if days_before[t] < ds.FIT_CHANCE:
            continue
        if fitted is None or t % ds.REFIT == 0:
            fitted = fit(X[:t][use[:t]], y[:t][use[:t]])
        out[t, ok[t]] = chance(fitted, X[t, ok[t]])
    return out


def score(p: np.ndarray, y: np.ndarray, base: np.ndarray) -> dict:
    at = np.isfinite(p) & np.isfinite(y) & np.isfinite(base)
    days = at.sum(axis=1) >= len(TIMES) // 2
    at = at & days[:, None]
    mine, theirs = np.where(at, (p - y) ** 2, 0), np.where(at, (base - y) ** 2, 0)
    gain = (theirs - mine).sum(axis=1)[days] / at.sum(axis=1)[days]          # one number a day
    half = len(gain) // 2
    P, Y = p[at], y[at]
    low, high = np.quantile(P, [0.1, 0.9])
    return {"days": int(days.sum()), "times": int(at.sum()), "share": float(Y.mean()),
            "brier": float(mine[at].mean()), "brier_base": float(theirs[at].mean()),
            "gain": float(gain.mean()), "luck": newey_west_chance(gain),
            "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean()),
            "lowest_tenth": {"said": float(P[P <= low].mean()), "happened": float(Y[P <= low].mean())},
            "highest_tenth": {"said": float(P[P >= high].mean()), "happened": float(Y[P >= high].mean())}}


def study(d: ds.Days, vix_by_day: dict[date, float], delay: int = 0) -> dict:
    t = table(d, vix_by_day, delay)
    return {q: score(walk(t["X"], t["y"][q]), t["y"][q], t["base"][q]) for q in QUESTIONS}


def passes(result: dict, question: str) -> bool:
    main = result["NIFTY"][question]
    return bool(main["gain"] > 0 and main["luck"] < 0.025 and main["first_half"] > 0 and main["second_half"] > 0
                and result["BANKNIFTY"][question]["gain"] > 0 and result["SENSEX"][question]["gain"] > 0)


def run(lake: Lake) -> dict:
    vix, source = ds.vix_closes(lake)
    out = {"vix_source": source}
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX")):
        out[symbol] = study(ds.load(lake, market, symbol), vix)
        print(f"{symbol}: {json.dumps(_clean(out[symbol]))}", flush=True)
    out["passes"] = {q: passes(out, q) for q in QUESTIONS}
    print("Passes:", out["passes"], flush=True)
    if out["passes"]["up"]:                                   # the check the rules ask for before it is believed
        late = {symbol: study(ds.load(lake, market, symbol), vix, delay=1)
                for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"))}
        for symbol, r in late.items():
            print(f"LATE {symbol}: {json.dumps(_clean(r['up']))}", flush=True)
        out["late"] = late | {"passes": passes(late, "up")}
        print("Up still passes started 5 minutes later:", out["late"]["passes"], flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
