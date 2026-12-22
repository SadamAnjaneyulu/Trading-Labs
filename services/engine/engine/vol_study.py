"""Do volatility forecasts improve a strategy's results when used to size trades or to skip days?

The rules below were fixed before the first run on real data. Changing one after seeing a result makes a new
experiment, which has to be counted as another try.

Data        NIFTY (primary) and BANKNIFTY (same rule, no re-fitting): stored 1 minute spot index bars,
            09:15 to 15:30, from 2020-01-01, built into 5 minute bars. Nothing from 2024-11-18 on is read,
            which is where NIFTY's held back days start.
Strategy    Opening range breakout: the first 3 bars are the range, the first close beyond it is traded at the
            next open, stop at the other side, target 2 times the risk, closed at the day's end, one trade a day,
            stop first when one bar touches both.
Forecasts   Each day's variance (5 minute squared moves plus the squared overnight gap) is forecast from earlier
            days only: HAR and GARCH(1,1), both refitted every day, against the last month's average, an
            exponential average and yesterday's value.
Rules       size    : position times (median of the last 250 forecasts / today's), kept between 0.5 and 2.
            skip calm / skip wild : no trade when today's forecast is in the lowest / highest third of the
            last 250 forecasts.
            range size : the same sizing from the opening range's width, which needs no forecast.
Control     Each rule's daily sizes are moved in time by every offset of 20 days or more. That keeps how often
            and how hard the rule acts, and how its choices cluster, and removes only its timing. The chance
            is adjusted for the six forecast rules by taking the best of them at every offset.
Pass        A forecast rule passes only if all five hold: a higher Sharpe after costs than constant size; an
            adjusted chance below 5%; better than the same rule fed the month's average (and, for sizing, than
            range sizing); better on BANKNIFTY too; better in both halves of the NIFTY days.

It writes nothing to the lake. Run: python -m engine.vol_study OUTPUT.json
"""
from __future__ import annotations

import base64
import gzip
import json
import math
import sys
from datetime import date, timedelta
from types import SimpleNamespace

import numpy as np

from .backtest import SEVEN, Bars, Execution, signals, simulate
from .lake import Lake
from .metrics import compute_metrics
from .nextday import day_variance, har_forecast, qlike, simple_forecasts
from .options import MIN_GARCH_RETURNS, fit_garch
from .trades import Trade

START, CUT = "2020-01-01T03:45:00+00:00", "2024-11-18T03:45:00+00:00"
HOURS = "09:15-15:30 Asia/Kolkata"
TEMPLATE = "opening_range_breakout"
PARAMS = {"range_bars": 3, "direction": "both", "stop_type": "range", "stop_value": 1.0,
          "target_type": "r", "target_value": 2.0, "intraday": True}
# NIFTY: the app's published cost, Rs 990 a round trip for one lot of 65. BANKNIFTY has no published row, so
# the app's index futures charge of 0.03% of each fill is used.
COSTS = {"NIFTY": {"point_value": 65.0, "cost_per_contract": 990.0, "fee_pct": 0.0},
         "BANKNIFTY": {"point_value": 1.0, "cost_per_contract": 0.0, "fee_pct": 0.03}}
SLIPPAGE_POINTS = 0.1
PAST, LEAST, SIZE_LIMITS, LEAST_SHIFT = 250, 60, (0.5, 2.0), 20
RULES = ("size", "skip calm", "skip wild")
FORECASTS = ("HAR", "GARCH")
NO_MODEL = "Month average"
PRIOR_TRIES = {"NIFTY": 4, "BANKNIFTY": 0}      # tries the app had already counted on the instrument


# ------------------------------------------------------------------ data
def load(lake: Lake, symbol: str) -> Bars:
    return Bars.from_table(lake.resample_bars("nse", symbol, "1m", 5, START, CUT, HOURS))


def daily(b: Bars) -> tuple[np.ndarray, np.ndarray]:
    """(variance, close) of every session, the variance measured as the Next day page does."""
    first, last = b.session_bounds()
    s = SimpleNamespace(n=len(first), rows=[np.arange(a, z + 1) for a, z in zip(first, last)],
                        o5=b.o, c5=b.c, C=b.c[last])
    var, _ = day_variance(s)
    return var, s.C


# ------------------------------------------------------------------ forecasts
def garch_walk(closes: np.ndarray, days_per_year: int = 252) -> np.ndarray:
    """GARCH's variance for each day, fitted on the closes before it. NaN until there are enough."""
    out = np.full(len(closes), np.nan)
    near = None
    for t in range(MIN_GARCH_RETURNS + 1, len(closes)):
        fit = fit_garch(closes[:t], days_per_year, near)
        near = (fit["omega"] * 1e4, fit["alpha"], fit["beta"])
        out[t] = fit["next_var"]
    return out


def level_matched(forecast: np.ndarray, actual: np.ndarray) -> np.ndarray:
    """The forecast rescaled by how far it sat from the measured variance on earlier days."""
    out = np.full(len(forecast), np.nan)
    ratio = actual / forecast
    for t in range(len(forecast)):
        past = ratio[max(0, t - PAST):t]
        past = past[np.isfinite(past)]
        if len(past) >= LEAST:
            out[t] = forecast[t] * past.mean()
    return out


def forecasts(var: np.ndarray, closes: np.ndarray) -> dict[str, np.ndarray]:
    n = len(var)
    simple = simple_forecasts(var)
    garch = garch_walk(closes)
    return {"HAR": har_forecast(var)[:n], "GARCH": garch, "GARCH level matched": level_matched(garch, var),
            "Month average": simple["Last month's average"][:n], "Exponential average": simple["Exponential average"][:n],
            "Yesterday": simple["Same as yesterday"][:n]}


def trailing(x: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For each day, where its value ranks among the PAST earlier ones (0 to 1) and their median."""
    rank, median = np.full(len(x), np.nan), np.full(len(x), np.nan)
    for t in range(len(x)):
        past = x[:t][np.isfinite(x[:t])][-PAST:]
        if len(past) >= LEAST and np.isfinite(x[t]):
            rank[t], median[t] = float((past <= x[t]).mean()), float(np.median(past))
    return rank, median


def third(rank: np.ndarray) -> np.ndarray:
    """0 calm, 1 normal, 2 wild, -1 unknown."""
    return np.where(~np.isfinite(rank), -1, np.where(rank <= 1 / 3, 0, np.where(rank > 2 / 3, 2, 1)))


def sizes(rule: str, value: np.ndarray) -> np.ndarray:
    """The position size of each day, from a value (forecast volatility or range width) known before the trade."""
    rank, median = trailing(value)
    if rule == "size":
        return np.clip(median / value, *SIZE_LIMITS)
    out = np.where(third(rank) == (0 if rule == "skip calm" else 2), 0.0, 1.0)
    out[~np.isfinite(rank)] = np.nan
    return out


# ------------------------------------------------------------------ the strategy
def trade_days(b: Bars, symbol: str) -> dict:
    """The strategy's trade of each session: money after costs, money before fees, return on the value traded,
    the opening range's width, and whether there was a trade."""
    cost = COSTS[symbol]
    first, last = b.session_bounds()
    ex = Execution(cost["point_value"], 1.0, cost["cost_per_contract"], SLIPPAGE_POINTS, "stop_first",
                   float(b.o[0] * cost["point_value"]), 252, cost["fee_pct"])
    entry, exit_, stop = signals(TEMPLATE, PARAMS, b, first, last)
    trades, reasons, ambiguous = simulate(TEMPLATE, PARAMS, b, ex, first, last, sig=(entry, exit_, stop))
    n = len(first)
    day = {d: i for i, d in enumerate(b.session_date)}
    net, gross, notional = np.zeros(n), np.zeros(n), np.zeros(n)
    traded = np.zeros(n, dtype=bool)
    for tr, d in trades:
        i = day[tr.day]
        value = d["entry"] * cost["point_value"]
        fee = cost["cost_per_contract"] + (d["entry"] + d["exit"]) * cost["point_value"] * cost["fee_pct"] / 100
        net[i], gross[i], notional[i], traded[i] = tr.pnl, tr.pnl + fee, value, True
    k = PARAMS["range_bars"]
    width = np.full(n, np.nan)          # every session's opening range, traded or not
    for i, (a, z) in enumerate(zip(first, last)):
        if z - a + 1 >= k:
            width[i] = (b.h[a:a + k].max() - b.l[a:a + k].min()) / b.o[a]
    return {"net": net, "gross": gross, "notional": notional, "traded": traded, "width": width,
            "capital": ex.capital, "reasons": reasons, "ambiguous": ambiguous}


# ------------------------------------------------------------------ measures
def weekday_slots(days: list[date]) -> tuple[np.ndarray, int]:
    """Where each session falls in the calendar the app's Sharpe uses: every weekday, and traded weekend days."""
    have, at, d, k = set(days), {}, days[0], 0
    while d <= days[-1]:
        if d.weekday() < 5 or d in have:
            at[d] = k
            k += 1
        d += timedelta(days=1)
    return np.array([at[d] for d in days]), k


def sharpes(rows: np.ndarray, length: int) -> np.ndarray:
    """Annual Sharpe of each row of daily money, padded with zeros to `length` days."""
    total, square = rows.sum(axis=-1), (rows ** 2).sum(axis=-1)
    mean = total / length
    var = (square - length * mean ** 2) / (length - 1)
    return np.where(var > 0, mean / np.sqrt(np.maximum(var, 1e-30)) * math.sqrt(252), 0.0)


def shifted(w: np.ndarray) -> np.ndarray:
    n = len(w)
    offsets = np.arange(LEAST_SHIFT, n - LEAST_SHIFT + 1)
    return w[(np.arange(n)[None, :] - offsets[:, None]) % n]


def timing(weights: dict[str, np.ndarray], money: np.ndarray, length: int, family: list[str]) -> dict:
    """Each rule's gain in Sharpe over constant size, and the chance that the same sizes at another time gain
    as much: alone, and against the best of the family."""
    base = float(sharpes(money, length))
    real, null = {}, {}
    for name, w in weights.items():
        real[name] = float(sharpes(w * money, length)) - base
        null[name] = sharpes(shifted(w) * money, length) - base
    scale = {k: (v.mean(), v.std() or 1.0) for k, v in null.items()}
    z = lambda k, x: (x - scale[k][0]) / scale[k][1]
    best = np.max(np.stack([z(k, null[k]) for k in family]), axis=0)
    out = {}
    for name in weights:
        k = len(null[name])
        out[name] = {"gain": real[name], "chance_alone": float((1 + (null[name] >= real[name]).sum()) / (1 + k)),
                     "chance_of_best": float((1 + (best >= z(name, real[name])).sum()) / (1 + k)) if name in family else None,
                     "shifted_median": float(np.median(null[name])), "shifted_95": float(np.quantile(null[name], 0.95)),
                     "offsets": int(k)}
    return out


def metrics(days: list[date], w: np.ndarray, money: np.ndarray, traded: np.ndarray, capital: float, tries: int) -> dict:
    use = np.flatnonzero(traded & (w > 0))
    ts = [Trade(day=days[i], ts="", pnl=float(w[i] * money[i]), secs=0, idx=int(k), mae=None, mfe=None)
          for k, i in enumerate(use)]
    m = compute_metrics(ts, capital, 252, tries, window=(days[0], days[-1])) if ts else None
    d = m.to_dict() if m else {}
    return {k: d.get(k, 0 if k == "total_trades" else None) for k in (*SEVEN, "dsr")}


def newey_west_chance(gain: np.ndarray, lags: int = 5) -> float:
    """One sided chance that the mean is above zero by luck, allowing for neighbouring days moving together."""
    e = gain - gain.mean()
    n = len(e)
    var = float(e @ e) / n
    for k in range(1, lags + 1):
        var += 2 * (1 - k / (lags + 1)) * float(e[k:] @ e[:-k]) / n
    if var <= 0:
        return 1.0
    return 0.5 * math.erfc(float(gain.mean()) / math.sqrt(var / n) / math.sqrt(2))


def forecast_scores(var: np.ndarray, fc: dict[str, np.ndarray], start: int) -> dict:
    """How close each forecast was, and how often it named the day calm, normal or wild correctly."""
    days = slice(start, len(var))
    actual = third(trailing(var)[0])
    loss = {k: qlike(var[days], v[days]) for k, v in fc.items()}
    rows = {}
    for name, v in fc.items():
        said = third(trailing(np.sqrt(v))[0])
        if name == "Yesterday":
            said = np.r_[-1, actual[:-1]]       # "tomorrow is what today was"
        s, a = said[days], actual[days]
        table = [[int(((s == i) & (a == j)).sum()) for j in range(3)] for i in range(3)]
        rows[name] = {"error": float(loss[name].mean()), "hit": float((s == a).mean()), "said_by_actual": table,
                      "beats": {base: newey_west_chance(loss[base] - loss[name])
                                for base in ("Month average", "Exponential average") if name != base}}
    return rows


def range_study(b: Bars, fc: dict[str, np.ndarray], start: int) -> dict:
    """At 09:30, how much of the rest of the day's high to low range is explained by the opening range, by a
    forecast, and by both. Each day is predicted by a line fitted on earlier days only."""
    first, last = b.session_bounds()
    n = len(first)
    rest, opening = np.full(n, np.nan), np.full(n, np.nan)
    for i, (a, z) in enumerate(zip(first, last)):
        if z - a + 1 > 6:
            opening[i] = math.log(max(b.h[a:a + 3].max() / b.l[a:a + 3].min() - 1, 1e-6))
            rest[i] = math.log(max(b.h[a + 3:z + 1].max() / b.l[a + 3:z + 1].min() - 1, 1e-6))

    har, garch = 0.5 * np.log(fc["HAR"]), 0.5 * np.log(fc["GARCH"])
    # Every predictor is fitted and scored on the same days, against the same average.
    ok = np.isfinite(np.column_stack([rest, opening, har, garch])).all(axis=1)

    def score(*cols):
        X = np.column_stack([np.ones(n), *cols])
        miss, base = [], []
        for t in range(start, n):
            use = ok[:t]
            if ok[t] and use.sum() >= 120:
                beta = np.linalg.lstsq(X[:t][use], rest[:t][use], rcond=None)[0]
                miss.append(rest[t] - X[t] @ beta)
                base.append(rest[t] - rest[:t][use].mean())
        return 1 - float(np.square(miss).sum() / np.square(base).sum())

    return {"Opening range only": score(opening), "HAR only": score(har), "GARCH only": score(garch),
            "Opening range and HAR": score(opening, har), "Opening range and GARCH": score(opening, garch)}


# ------------------------------------------------------------------ one instrument
def study(b: Bars, symbol: str, fc: dict[str, np.ndarray] | None = None) -> dict:
    var, closes = daily(b)
    fc = fc or forecasts(var, closes)
    t = trade_days(b, symbol)
    vol = {k: np.sqrt(v) for k, v in fc.items()}
    all_w = {f"{rule}: {name}": sizes(rule, vol[name]) for name in (*FORECASTS, NO_MODEL) for rule in RULES}
    all_w["size: opening range"] = sizes("size", t["width"])
    # Every rule is measured on the same days: the first day all of them have a value onwards. A day too short
    # to have an opening range has no trade, so its size does not matter.
    all_w["size: opening range"] = np.where(~t["traded"] & (np.arange(len(var)) >= MIN_GARCH_RETURNS), 1.0,
                                            all_w["size: opening range"])
    ready = np.all([np.isfinite(w) for w in all_w.values()], axis=0)
    missing = np.flatnonzero(~ready)
    start = int(missing[-1]) + 1 if len(missing) else 0
    days = b.session_date[start:]
    weights = {k: w[start:] for k, w in all_w.items()}
    net, gross, traded = t["net"][start:], t["gross"][start:], t["traded"][start:]
    slots, length = weekday_slots(days)
    family = [f"{rule}: {name}" for name in FORECASTS for rule in RULES]
    tries = PRIOR_TRIES[symbol] + len(weights)
    half = len(days) // 2
    constant = np.ones(len(days))

    def measure(w):
        out = {"after_costs": metrics(days, w, net, traded, t["capital"], tries),
               "before_costs": metrics(days, w, gross, traded, t["capital"], tries),
               "mean_size": float(w[traded].mean())}
        # One calendar for every Sharpe: a weekend session a rule skips still counts, as a day with nothing.
        out["after_costs"]["sharpe"] = float(sharpes(w * net, length))
        out["before_costs"]["sharpe"] = float(sharpes(w * gross, length))
        for label, part in (("first_half", slice(0, half)), ("second_half", slice(half, None))):
            at, size = weekday_slots(days[part])
            out[label] = float(sharpes(w[part] * net[part], size))
        return out

    by_third = {}
    with np.errstate(invalid="ignore", divide="ignore"):
        per = lambda money: np.where(t["notional"] > 0, money / t["notional"] * 1e4, 0.0)[start:]
        net_bps, gross_bps = per(t["net"]), per(t["gross"])
    for name in (*FORECASTS, NO_MODEL):
        cls = third(trailing(vol[name])[0])[start:]
        rows = []
        for k, label in enumerate(("calm", "normal", "wild")):
            m = traded & (cls == k)
            count = int(m.sum())
            rows.append({"forecast": label, "trades": count,
                         "win_rate": float((net[m] > 0).mean() * 100) if count else None,
                         "before_bps": float(gross_bps[m].mean()) if count else None,
                         "after_bps": float(net_bps[m].mean()) if count else None,
                         "spread_bps": float(gross_bps[m].std()) if count else None})
        by_third[name] = rows

    full = metrics(b.session_date, np.ones(len(var)), t["net"], t["traded"], t["capital"], 1)
    return {
        "symbol": symbol, "sessions": len(var), "first": b.session_date[0].isoformat(), "last": b.session_date[-1].isoformat(),
        "scored_from": days[0].isoformat(), "scored_days": len(days), "half_from": days[half].isoformat(),
        "whole_period": full | {"net_money": float(t["net"].sum()), "gross_money": float(t["gross"].sum())},
        "exit_reasons": t["reasons"], "ambiguous_bars": t["ambiguous"], "capital": t["capital"], "tries": tries,
        "forecasts": forecast_scores(var, fc, start),
        "range_after_0930": range_study(b, fc, start),
        "by_third": by_third,
        "constant": measure(constant),
        "rules": {k: measure(w) for k, w in weights.items()},
        "timing_after_costs": timing(weights, net, length, family),
        "timing_before_costs": timing(weights, gross, length, family),
        "curves": {"days": [d.isoformat() for d in days],
                   "constant": np.round(np.cumsum(net)).tolist(),
                   **{k: np.round(np.cumsum(weights[k] * net)).tolist() for k in family}},
    }


def verdicts(main: dict, other: dict) -> dict:
    """The five conditions, fixed above, for every forecast rule."""
    out = {}
    sharpe = lambda r, k: r["rules"][k]["after_costs"]["sharpe"]
    for name in FORECASTS:
        for rule in RULES:
            k = f"{rule}: {name}"
            rivals = [f"{rule}: {NO_MODEL}"] + (["size: opening range"] if rule == "size" else [])
            base = main["constant"]
            tests = {
                "higher_sharpe": main["timing_after_costs"][k]["gain"] > 0,
                "beats_shifted": main["timing_after_costs"][k]["chance_of_best"] < 0.05,
                "beats_no_model": all(sharpe(main, k) > sharpe(main, r) for r in rivals),
                "holds_on_other": other["timing_after_costs"][k]["gain"] > 0,
                "both_halves": all(main["rules"][k][h] > base[h] for h in ("first_half", "second_half")),
            }
            out[k] = tests | {"passes": all(tests.values()), "profitable_after_costs": sharpe(main, k) > 0}
    return out


def run(lake: Lake) -> dict:
    out = {}
    for symbol in ("NIFTY", "BANKNIFTY"):
        out[symbol] = study(load(lake, symbol), symbol)
        print(f"{symbol}: {out[symbol]['sessions']} sessions done", flush=True)
    out["verdicts"] = verdicts(out["NIFTY"], out["BANKNIFTY"])
    return out


def _clean(x):
    if isinstance(x, float):
        return round(x, 6) if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_clean(v) for v in x]
    return x


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as f:
        json.dump(result, f, allow_nan=False)
    packed = base64.b64encode(gzip.compress(json.dumps(result, separators=(",", ":")).encode())).decode()
    print("RESULT-BEGIN")             # the whole result, so it can be read back from the job log
    for i in range(0, len(packed), 4000):
        print(packed[i:i + 4000])
    print("RESULT-END")
