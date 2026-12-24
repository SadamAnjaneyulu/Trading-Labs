"""Can we say at 15:15 how Nifty will open tomorrow? Rules approved by the user before any run.

Gap       log(next session's first price / today's last price). NIFTY spot.
Known     Everything up to 15:15 today. The inputs are the fixed list in NAMES.
Classes   up: gap of +0.20% or more. down: -0.20% or less. flat: between them.
Learning  Every stored session whose next session is before 2024-11-15. Each is forecast from earlier days only, the
          models refitted at the start of each month, after 250 sessions. For each output the candidate with the
          lower score here is the one that goes to the test.
Test      Sessions from 2025-07-10 whose next session is 2026-12-22 or earlier. The picked model is fitted once, on the
          learning days, and never refitted. 2024-11-18 to 2025-07-09 is read as inputs only (the last 22 days, the
          last 5 days): nothing there is fitted on, scored or summarised. The rivals learn day by day from earlier
          learning and test days, so they may learn from new days while the picked model may not.

Candidates
  chance      logistic regression (one against the rest, then shared out to 1); LightGBM, settings fixed
  percentiles linear quantile regression; HAR width; GARCH(1,1) width. A width is the forecast size of the gap times
              the percentiles of past gaps divided by their own forecast size.
  expected    linear regression (one candidate)

Pass marks on the test days, fixed before any run. "Luck" allows for good and bad days coming in runs (Newey-West).
  chance       lower Brier than the usual shares AND than a logistic rule that sees only the day's return, each with
               luck under 2.5%, ahead in both halves
  percentiles  lower pinball loss than the usual percentiles, luck under 5%, and the gap falls below the 5th and above
               the 95th on 2% to 8% of days
  expected     smaller average miss than the usual average gap, luck under 5%
  after it     the next day, open to close, signed by the side the chance leaned to, is away from zero with luck under
               5% either way. The side is up or down, whichever stands further above its usual share.
Fewer than 40 scored days leaves a mark open. Calibration is shown and not marked. No trade is simulated.

A session needs a price in its first 2 minutes and one after 15:25. A gap is not measured across more than 5 calendar
days (missing data). Only one gap rule family was tried on the learning days before: follow and fade trades by gap
size, which failed (reel study).

Run: python -m engine.forecasting.overnight_gap OUTPUT.json --learning     (reads nothing after 2024-11-14)
     python -m engine.forecasting.overnight_gap OUTPUT.json                (learning, then the test)
It writes nothing to the lake and prints summaries only, never bars.
"""
from __future__ import annotations

import json
import math
import sys
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .. import day_study as ds
from .. import straddle_study as ss
from ..lake import Lake
from ..options import fit_garch
from ..vol_study import newey_west_chance
from . import calibration as cal
from .evaluation import LEAST_DAYS, beats, clean

LEARN_END = date(2024, 11, 15)                  # a learning gap must have opened before this
FIRST, LAST = date(2025, 7, 10), date(2026, 12, 22)
PERIODS = (("up to Aug 2025", date(2025, 7, 10), date(2025, 8, 31)),
           ("Sep 2025 to Mar 2026", date(2025, 9, 1), date(2026, 3, 31)),
           ("Apr 2026 on", date(2026, 4, 1), date(2026, 12, 22)))
FLAT = 0.002
CLASSES = ("down", "flat", "up")
TAUS = np.array([0.05, 0.5, 0.95])
WARM = 250                                      # sessions before the first learning forecast
NAMES = ("from the open", "from the last close", "last 30 minutes", "place in the day's range",
         "movement against 22 days", "this morning's gap", "5 day return", "India VIX", "India VIX change",
         "days to the next session")
DAY_RETURN = NAMES.index("from the last close")
# Minutes after 09:15. A price "at 15:15" is the close of the last bar that began before it.
AT, HALF_HOUR_BEFORE, END = 360, 330, 375


# ------------------------------------------------------------------ one row a session
@dataclass
class Table:
    dates: list
    X: np.ndarray            # sessions x inputs, all known at 15:15
    gap: np.ndarray          # log(next open / today's last price), NaN when there is no next session to measure
    day_after: np.ndarray    # the next session's own move, open to close
    next_date: list
    close: np.ndarray
    vix: np.ndarray          # India VIX at 15:15


def _minutes(bars) -> dict:
    """{session date: (minutes after 09:15, open, high, low, close)} in time order."""
    if not bars.num_rows:
        return {}
    _, minute = ss.minute_of_day(bars["ts"])
    cols = [np.asarray(bars[k].to_numpy(zero_copy_only=False), float) for k in ("open", "high", "low", "close")]
    sessions = bars["session_date"].to_pylist()
    cut = [0] + [i for i in range(1, len(sessions)) if sessions[i] != sessions[i - 1]] + [len(sessions)]
    out = {}
    for a, z in zip(cut[:-1], cut[1:]):
        keep = np.flatnonzero((minute[a:z] >= 0) & (minute[a:z] < END)) + a
        if len(keep):
            out[sessions[a]] = (minute[keep], *(c[keep] for c in cols))
    return out


def _upto(minute: np.ndarray, value: np.ndarray, stop: int, fresh: int = 10) -> float:
    """The last value from a bar that began before `stop`, unless it is more than `fresh` minutes old."""
    i = int(np.searchsorted(minute, stop)) - 1
    return float(value[i]) if i >= 0 and minute[i] >= stop - fresh else math.nan


def table(bars, vix_bars) -> Table:
    days, vix = _minutes(bars), _minutes(vix_bars)
    dates, rows = [], []
    for day in sorted(days):
        m, o, h, l, c = days[day]
        opening = float(o[0]) if m[0] <= 1 else math.nan
        closing = _upto(m, c, END, 5)
        if not (math.isfinite(opening) and math.isfinite(closing)):
            continue                                     # a short or broken session: no row, and no gap into it
        price = _upto(m, c, AT)
        inside = m < AT
        fives = [opening] + [_upto(m, c, k) for k in range(5, AT + 1, 5)]
        moves = np.diff(np.log(fives))
        v = vix.get(day)
        dates.append(day)
        rows.append({"open": opening, "close": closing, "price": price, "before": _upto(m, c, HALF_HOUR_BEFORE),
                     "high": float(h[inside].max()) if inside.any() else math.nan,
                     "low": float(l[inside].min()) if inside.any() else math.nan,
                     "rv": float(np.nansum(moves ** 2)) if np.isfinite(moves).mean() > 0.9 else math.nan,
                     "vix": _upto(v[0], v[4], AT) if v else math.nan,
                     "vix_close": _upto(v[0], v[4], END) if v else math.nan})
    n = len(dates)
    get = lambda k: np.array([r[k] for r in rows], float)
    opening, closing, price, before, high, low, rv, vix_at, vix_close = (get(k) for k in
        ("open", "close", "price", "before", "high", "low", "rv", "vix", "vix_close"))
    # The next row must be the very next stored session: a gap is never measured across a broken one.
    order = sorted(days)
    following = dict(zip(order, order[1:]))
    near = np.array([i + 1 < n and following[dates[i]] == dates[i + 1] and (dates[i + 1] - dates[i]).days <= 5
                     for i in range(n)], bool)
    X = np.full((n, len(NAMES)), np.nan)
    with np.errstate(invalid="ignore", divide="ignore"):
        for i in range(22, n):
            past = rv[i - 22:i]
            usual = np.nanmean(past) if np.isfinite(past).sum() >= 15 else math.nan
            span = high[i] - low[i]
            X[i] = (math.log(price[i] / opening[i]), math.log(price[i] / closing[i - 1]),
                    math.log(price[i] / before[i]), (price[i] - low[i]) / span if span > 0 else 0.5,
                    math.log(max(rv[i], 1e-10) / usual), math.log(opening[i] / closing[i - 1]),
                    math.log(price[i] / closing[i - 5]), vix_at[i], math.log(vix_at[i] / vix_close[i - 1]),
                    (dates[i + 1] - dates[i]).days if near[i] else math.nan)
    gap, after = np.full(n, np.nan), np.full(n, np.nan)
    for i in np.flatnonzero(near):
        gap[i] = math.log(opening[i + 1] / closing[i])
        after[i] = math.log(closing[i + 1] / opening[i + 1])
    return Table(dates, X, gap, after, [dates[i + 1] if near[i] else None for i in range(n)], closing, vix_at)


def which(gap: np.ndarray) -> np.ndarray:
    """0 down, 1 flat, 2 up, -1 unknown."""
    return np.where(~np.isfinite(gap), -1, np.where(gap >= FLAT, 2, np.where(gap <= -FLAT, 0, 1)))


# ------------------------------------------------------------------ models. Each takes rows to fit on and rows to say
def _standard(A: np.ndarray, B: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    mean, sd = A.mean(axis=0), np.where(A.std(axis=0) > 0, A.std(axis=0), 1.0)
    one = lambda M: np.column_stack([np.ones(len(M)), (M - mean) / sd])
    return one(A), one(B)


def chance_logistic(X, y, at, columns=None):
    A, B = X[y[0]] if columns is None else X[y[0]][:, columns], X[at] if columns is None else X[at][:, columns]
    A, B = _standard(A, B)
    p = np.column_stack([1 / (1 + np.exp(-np.clip(B @ ds.logistic(A, (y[1] == k).astype(float)), -30, 30)))
                         for k in range(3)])
    return p / p.sum(axis=1, keepdims=True)


def chance_boost(X, y, at):
    import lightgbm as lgb                      # installed for the study run, not part of the site
    model = lgb.train({"objective": "multiclass", "num_class": 3, "learning_rate": 0.02, "num_leaves": 7, "max_depth": 3,
                       "min_data_in_leaf": 50, "deterministic": True, "force_row_wise": True, "seed": 1,
                       "num_threads": 1, "verbosity": -1}, lgb.Dataset(X[y[0]], label=y[1]), num_boost_round=200)
    return model.predict(X[at])


def quantile_line(A: np.ndarray, y: np.ndarray, tau: float) -> np.ndarray:
    """Coefficients of the linear tau quantile, by repeatedly reweighted least squares."""
    beta = np.linalg.lstsq(A, y, rcond=None)[0]
    for _ in range(200):
        r = y - A @ beta
        w = np.where(r > 0, tau, 1 - tau) / np.maximum(np.abs(r), 1e-4)
        new = np.linalg.solve((A * w[:, None]).T @ A + 1e-9 * np.eye(A.shape[1]), A.T @ (w * y))
        done = np.abs(new - beta).max() < 1e-7
        beta = new
        if done:
            break
    return beta


def bands_quantile(X, gap, fit, at):
    A, B = _standard(X[fit], X[at])
    unit = gap[fit].std() or 1.0
    q = np.column_stack([B @ quantile_line(A, gap[fit] / unit, t) * unit for t in TAUS])
    return np.sort(q, axis=1)


def _har_inputs(gap: np.ndarray) -> np.ndarray:
    """For each row: 1, the log of the squared gap before it, of the last 5's mean and of the last 22's."""
    n = len(gap)
    known = np.flatnonzero(np.isfinite(gap))
    sq = np.maximum(gap[known] ** 2, 1e-8)
    out = np.full((n, 4), np.nan)
    for t in range(n):
        k = int(np.searchsorted(known, t))                        # gaps known before row t
        if k >= 22:
            out[t] = 1.0, math.log(sq[k - 1]), math.log(sq[k - 5:k].mean()), math.log(sq[k - 22:k].mean())
    return out


def size_har(H, gap, fit, at):
    """Forecast variance of the gap for the fitted rows and the rows asked for."""
    use = fit[np.isfinite(H[fit]).all(axis=1)]
    y = np.log(np.maximum(gap[use] ** 2, 1e-8))
    beta = np.linalg.lstsq(H[use], y, rcond=None)[0]
    return np.exp(H @ beta)                                      # a scale: its level is set by the percentiles


def size_garch(gap, fit, at):
    """GARCH(1,1) fitted on the fitted rows' gaps, then run forward with those settings."""
    past = gap[fit]
    g = fit_garch(np.exp(np.r_[0.0, np.cumsum(past)]))
    mu = past.mean()
    var = np.full(len(gap), np.nan)
    h = past.var()
    for t in range(len(gap)):
        var[t] = h
        if np.isfinite(gap[t]):
            h = g["omega"] + g["alpha"] * (gap[t] - mu) ** 2 + g["beta"] * h
    return var


def bands_width(var: np.ndarray, gap, fit, at):
    """Past gaps divided by their own forecast size give the shape; today's forecast size gives the width."""
    use = fit[np.isfinite(var[fit]) & (var[fit] > 0)]
    z = gap[use] / np.sqrt(var[use])
    return np.sqrt(var[at])[:, None] * np.quantile(z, TAUS)[None, :]


def expected_line(X, gap, fit, at):
    A, B = _standard(X[fit], X[at])
    return B @ np.linalg.lstsq(A, gap[fit], rcond=None)[0]


# ------------------------------------------------------------------ running them
def usable(t: Table) -> np.ndarray:
    return np.isfinite(t.X).all(axis=1) & np.isfinite(t.gap)


def forecasts(t: Table, fit: np.ndarray, at: np.ndarray, H: np.ndarray, chances: tuple, bands: tuple) -> dict:
    """Every named candidate's forecast for the rows `at`, fitted on the rows `fit`."""
    y = (fit, which(t.gap[fit]))
    out = {}
    for name in chances:
        out[name] = chance_boost(t.X, y, at) if name == "LightGBM" else chance_logistic(t.X, y, at)
    for name in bands:
        if name == "quantile regression":
            out[name] = bands_quantile(t.X, t.gap, fit, at)
        else:
            var = size_har(H, t.gap, fit, at) if name == "HAR width" else size_garch(t.gap, fit, at)
            out[name] = bands_width(var, t.gap, fit, at)
    out["expected"] = expected_line(t.X, t.gap, fit, at)
    return out


def rivals(t: Table, learnable: np.ndarray, rows: np.ndarray) -> dict:
    """For each scored row, what was usual before it, learnt only from `learnable` rows. Refits monthly."""
    share, day_rule = (np.full((len(rows), 3), np.nan) for _ in range(2))
    usual_q = np.full((len(rows), 3), np.nan)
    usual_mean = np.full(len(rows), np.nan)
    month, held = None, None
    for j, i in enumerate(rows):
        past = np.flatnonzero(learnable[:i])
        if len(past) < WARM:
            continue
        g = t.gap[past]
        share[j] = [(which(g) == k).mean() for k in range(3)]
        usual_q[j] = np.quantile(g, TAUS)
        usual_mean[j] = g.mean()
        now = (t.dates[i].year, t.dates[i].month)
        if now != month:
            month, held = now, past
        day_rule[j] = chance_logistic(t.X, (held, which(t.gap[held])), np.array([i]), columns=[DAY_RETURN])[0]
    return {"usual shares": share, "day's return rule": day_rule, "usual percentiles": usual_q, "usual gap": usual_mean}


def brier(p: np.ndarray, k: np.ndarray) -> np.ndarray:
    return ((p - np.eye(3)[k]) ** 2).sum(axis=1)


def pinball(q: np.ndarray, gap: np.ndarray) -> np.ndarray:
    r = gap[:, None] - q
    return np.maximum(TAUS * r, (TAUS - 1) * r).sum(axis=1)


CHANCES = ("logistic", "LightGBM")
BANDS = ("quantile regression", "HAR width", "GARCH width")


def learning(t: Table, chances: tuple = CHANCES, bands: tuple = BANDS) -> dict:
    """Walk forward over the learning rows and pick one candidate for each output."""
    learn = usable(t) & np.array([x is not None and x < LEARN_END for x in t.next_date])
    rows = np.flatnonzero(learn)[WARM:]
    if len(rows) < LEAST_DAYS:
        raise ValueError(f"Only {len(rows)} learning days can be forecast.")
    H = _har_inputs(t.gap)
    shape = {name: np.full((len(rows), 3), np.nan) for name in chances + bands}
    expected = np.full(len(rows), np.nan)
    months = [(t.dates[i].year, t.dates[i].month) for i in rows]
    start = 0
    while start < len(rows):
        stop = start
        while stop < len(rows) and months[stop] == months[start]:
            stop += 1
        at = rows[start:stop]
        fit = np.flatnonzero(learn[:at[0]])
        got = forecasts(t, fit, at, H, chances, bands)
        for name in shape:
            shape[name][start:stop] = got[name]
        expected[start:stop] = got["expected"]
        start = stop
    other = rivals(t, learn, rows)
    k, gap = which(t.gap[rows]), t.gap[rows]
    scores = {"chance": {n: float(brier(shape[n], k).mean()) for n in chances}
              | {n: float(brier(other[n], k).mean()) for n in ("usual shares", "day's return rule")},
              "percentiles": {n: float(pinball(shape[n], gap).mean()) for n in bands}
              | {"usual percentiles": float(pinball(other["usual percentiles"], gap).mean())},
              "expected, average miss in points": {
                  "linear": float((np.abs(expected - gap) * t.close[rows]).mean()),
                  "usual gap": float((np.abs(other["usual gap"] - gap) * t.close[rows]).mean())}}
    picked = {"chance": min(chances, key=scores["chance"].get), "percentiles": min(bands, key=scores["percentiles"].get)}
    return {"days": int(len(rows)), "first": t.dates[rows[0]].isoformat(), "last": t.dates[rows[-1]].isoformat(),
            "rows_to_fit": int(learn.sum()), "shares": {c: float((k == j).mean()) for j, c in enumerate(CLASSES)},
            "scores": scores, "picked": picked}


def marks(rows_at: np.ndarray, t: Table, got: dict, other: dict, scored: np.ndarray) -> dict:
    """Every pass mark over the scored rows picked by the mask `rows_at`."""
    i = scored[rows_at]
    gap, k = t.gap[i], which(t.gap[i])
    p, q, e = got["chance"][rows_at], got["percentiles"][rows_at], got["expected"][rows_at]
    share, rule = other["usual shares"][rows_at], other["day's return rule"][rows_at]
    out: dict = {}

    against = {name: beats(brier(v, k) - brier(p, k), 0.025, halves=True)
               for name, v in (("usual shares", share), ("day's return rule", rule))}
    both = [m["passes"] for m in against.values()]
    out["up, down, flat"] = {"against": against, "passes": False if False in both else None if None in both else True}

    size = beats(pinball(other["usual percentiles"][rows_at], gap) - pinball(q, gap), 0.05)
    below, above = float((gap < q[:, 0]).mean()), float((gap > q[:, 2]).mean())
    enough = len(i) >= LEAST_DAYS
    out["percentiles"] = {"against": {"usual percentiles": size}, "below the 5th": below, "above the 95th": above,
                          "passes": bool(size["passes"] and 0.02 <= below <= 0.08 and 0.02 <= above <= 0.08) if enough else None}

    miss, usual_miss = np.abs(e - gap), np.abs(other["usual gap"][rows_at] - gap)
    expected = beats(usual_miss - miss, 0.05)
    out["expected gap"] = {"against": {"usual gap": expected}, "passes": expected["passes"],
                           "average_miss_points": float((miss * t.close[i]).mean()),
                           "usual_miss_points": float((usual_miss * t.close[i]).mean())}

    lean = p - share
    side = np.where((lean[:, 2] >= lean[:, 0]) & (lean[:, 2] > 0), 1,
                    np.where((lean[:, 0] > lean[:, 2]) & (lean[:, 0] > 0), -1, 0))
    moved = (side * t.day_after[i])[(side != 0) & np.isfinite(t.day_after[i])]
    after: dict = {"days": int(len(moved)), "passes": None}
    if len(moved) >= LEAST_DAYS:
        one = newey_west_chance(moved)
        luck = float(2 * min(one, 1 - one))
        after |= {"mean_move": float(moved.mean()), "luck": luck, "passes": bool(luck < 0.05),
                  "shows": ("carries on" if moved.mean() > 0 else "reverses") if luck < 0.05 else "neither shown"}
    out["after the gap"] = after
    return out


def test(t: Table, picked: dict) -> dict:
    """The picked models, fitted on the learning rows and never again, against the newer days."""
    ok = usable(t)
    learn = ok & np.array([x is not None and x < LEARN_END for x in t.next_date])
    new = ok & np.array([d >= FIRST and x is not None and x <= LAST for d, x in zip(t.dates, t.next_date)])
    fit, rows = np.flatnonzero(learn), np.flatnonzero(new)
    if not len(rows):
        raise ValueError("No test days are stored.")
    H = _har_inputs(t.gap)
    said = forecasts(t, fit, rows, H, (picked["chance"],), (picked["percentiles"],))
    got = {"chance": said[picked["chance"]], "percentiles": said[picked["percentiles"]], "expected": said["expected"]}
    other = rivals(t, learn | new, rows)
    dates = [t.dates[i] for i in rows]
    k = which(t.gap[rows])
    out = {"days": int(len(rows)), "first": dates[0].isoformat(), "last": dates[-1].isoformat(),
           "shares": {c: float((k == j).mean()) for j, c in enumerate(CLASSES)},
           "verdict": marks(np.ones(len(rows), bool), t, got, other, rows), "periods": {}}
    for name, first, last in PERIODS:
        mask = np.array([first <= d <= last for d in dates])
        if mask.any():
            out["periods"][name] = {"days": int(mask.sum()), "marks": marks(mask, t, got, other, rows)}
    # Calm and wild by India VIX at 15:15, the thirds cut on the learning days.
    low, high = np.quantile(t.vix[fit], [1 / 3, 2 / 3])
    group = np.where(t.vix[rows] <= low, 0, np.where(t.vix[rows] > high, 2, 1))
    calibration = {}
    for j, c in enumerate(CLASSES):
        p, y = got["chance"][:, j], (k == j).astype(float)
        calibration[c] = {"all": cal.report(p, y),
                          "by VIX": {n: cal.report(p[group == g], y[group == g]) for g, n in enumerate(("calm", "normal", "wild"))},
                          "by period": {n: cal.report(p[m], y[m]) for n, a, z in PERIODS
                                        for m in [np.array([a <= d <= z for d in dates])] if m.any()}}
    out["calibration"] = calibration
    return out


# ------------------------------------------------------------------ data
def read(lake: Lake, end: date) -> Table:
    """Stored sessions before `end`."""
    start = datetime.fromisoformat(ds.START)
    stop = datetime.combine(end, datetime.min.time(), timezone.utc)
    get = lambda symbol: lake.read_bars("nse", symbol, "1m", start.isoformat(), stop.isoformat(), hours=ds.HOURS)
    return table(get("NIFTY"), get("INDIAVIX"))


if __name__ == "__main__":
    only_learning = "--learning" in sys.argv
    today = datetime.now(timezone.utc).date()
    t = read(Lake.from_env(), LEARN_END if only_learning else min(today, LAST + timedelta(days=1)))
    print("SESSIONS", len(t.dates), "usable", int(usable(t).sum()), flush=True)
    result = {"learning": learning(t)}
    print("LEARNING", json.dumps(clean(result["learning"]), separators=(",", ":")), flush=True)
    if not only_learning:
        result["test"] = test(t, result["learning"]["picked"])
    result = clean(result)
    with open(sys.argv[1], "w") as f:
        json.dump(result, f, allow_nan=False)
    print("RESULT", json.dumps(result, separators=(",", ":"), allow_nan=False), flush=True)
