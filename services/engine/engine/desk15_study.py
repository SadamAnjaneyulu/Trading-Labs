"""The next 15 minutes with what a desk watches: futures flow, basis, open interest, VIX and the other index.

Round 2, after next15_study.py. Rules written before the first run on real data. Asked at every 5 minute close from
09:30 to 15:00.

Calls (up, and directional, as defined in next15_study.py)
  Base     how often it happened at that time of day on earlier days.
  Price    next15_study.py's model (index prices and VIX only), unchanged.
  Desk     the same fit with DESK added.
Size (how far price moves in the next 15 minutes: the sum of the three bars' Parkinson variances)
  Recent   the usual size at that time, leaned towards the last 15 minutes' size against usual by a weight
  Day      the same, leaned towards the whole day's size so far. Both weights from 0, 0.1 ... 1 are chosen each day
           from earlier days only.
  Price    a line in logs on PRICE_SIZE, fitted on earlier days, refitted every 20 days.
  Desk     the same with DESK_SIZE added.
  Every size forecast is then rescaled by how it sat against outcomes on earlier days.
Score      Brier for calls, QLIKE for size; lower is better. One number a day: the reference's score less the model's,
           averaged over the times.
Beats      That number is above zero on NIFTY with a one sided Newey-West chance of luck below 0.01 (more than one
           round of tries), above zero in both halves of the days, and above zero on BANKNIFTY and SENSEX.
Use        Size: Price must beat both Recent and Day to be shown at all; Desk replaces it only if it beats Price.
           Up: round 1's Price model already passed; Desk replaces it only if Desk beats both Base and Price, also when
           the 15 minutes start 5 minutes later.
           Directional: shown only if Desk beats Base.

Front month futures: on each day the nearest stored expiry with a full enough day. Signed volume is each minute's
volume counted up or down as the price went from the minute before. Not tested, because it is not stored: order book,
option open interest (dealer gamma), and the index's own shares (breadth).

Changed after the first run stopped, before any size result was seen: SENSEX futures start too late for the Desk
fit to have a single day, so where an index has no scored day it is left out of that comparison (NIFTY never is).
NIFTY's and BANKNIFTY's up results had been printed by then.

Data as day_study.py: 2020-01 up to 2024-11-14. The held back days are not read. Writes nothing to the lake.
Run: python -m engine.desk15_study OUTPUT.json
"""
from __future__ import annotations

import json
import sys
from datetime import date

import numpy as np
import pyarrow as pa

from . import day_study as ds
from . import next15_study as nx
from .lake import Lake
from .nextday import qlike
from .update_study import WEIGHTS, best_so_far, rescale
from .vol_study import HOURS, START, CUT, _clean, newey_west_chance

LUCK = 0.01
CLIP = 10.0
DESK = ("signed futures volume, last 5 minutes", "signed futures volume, last 15 minutes",
        "signed futures volume, day so far", "futures volume, last 15 minutes against usual",
        "basis change, last 15 minutes", "basis change since the open", "open interest change, last 15 minutes",
        "open interest change since the open", "other index less own, last 5 minutes",
        "other index less own, last 15 minutes", "VIX change, last 15 minutes", "VIX change since the open",
        "move since yesterday's close", "the same after 14:45")
PRICE_SIZE = ("usual size at this time", "size of the last 5 minutes", "of the last 15 minutes", "of the last hour",
              "of the day so far", "09:15 forecast", "India VIX", "time of day", "time of day squared")
DESK_SIZE = ("futures volume against usual", "one sidedness of futures volume", "VIX change, last 15 minutes",
             "other index's size, last 15 minutes", "basis change", "open interest change")
FUTURE_FIELDS = ("close", "volume", "signed", "oi")


# ------------------------------------------------------------------ data
def future_slots(t: pa.Table) -> dict[date, dict[str, np.ndarray]]:
    """One contract's 1 minute bars as 5 minute slots a day: close, volume, signed volume and open interest."""
    days = t["session_date"].to_pylist()
    second = np.asarray(t["ts"].cast(pa.timestamp("s", tz="UTC"), safe=False).cast(pa.int64()).to_numpy(zero_copy_only=False))
    slot = (second % 86400 - ds.OPEN_UTC) // 300
    col = {k: np.nan_to_num(np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float))
           for k in ("open", "close", "volume", "open_interest")}
    first = [0] + [i for i in range(1, len(days)) if days[i] != days[i - 1]] + [len(days)]
    out = {}
    for a, z in zip(first[:-1], first[1:]):
        at = slot[a:z]
        inside = (at >= 0) & (at < ds.BARS_A_DAY)
        have, start = np.unique(at[inside], return_index=True)
        if len(have) < ds.LEAST_BARS:
            continue
        o, c, v, oi = (col[k][a:z][inside] for k in ("open", "close", "volume", "open_interest"))
        signed = v * np.sign(c - np.r_[o[0], c[:-1]])
        end = np.r_[start[1:], len(c)] - 1
        day = {k: np.full(ds.BARS_A_DAY, np.nan) for k in FUTURE_FIELDS}
        day["close"][have], day["oi"][have] = c[end], oi[end]
        day["volume"][have] = np.add.reduceat(v, start)
        day["signed"][have] = np.add.reduceat(signed, start)
        for j in range(1, int(have[-1]) + 1):                    # a slot with no trade: last price, nothing traded
            if np.isnan(day["close"][j]):
                day["close"][j], day["oi"][j] = day["close"][j - 1], day["oi"][j - 1]
                day["volume"][j] = day["signed"][j] = 0.0
        out[days[a]] = day
    return out


def front(contracts: dict[date, dict], dates: list) -> dict[str, np.ndarray]:
    """For each day, the nearest expiry that has that day. NaN where none does."""
    out = {k: np.full((len(dates), ds.BARS_A_DAY), np.nan) for k in FUTURE_FIELDS}
    order = sorted(contracts)
    for i, day in enumerate(dates):
        for expiry in order:
            if expiry >= day and day in contracts[expiry]:
                for k in FUTURE_FIELDS:
                    out[k][i] = contracts[expiry][day][k]
                break
    return out


def closes_on(d: ds.Days, dates: list) -> np.ndarray:
    """Another series' 5 minute closes on these dates, NaN where it has none."""
    by = {x: d.c[i] for i, x in enumerate(d.dates)}
    return np.array([by.get(x, np.full(ds.BARS_A_DAY, np.nan)) for x in dates])


def parkinson(d: ds.Days) -> np.ndarray:
    return np.log(d.h / d.l) ** 2 / (4 * np.log(2))


# ------------------------------------------------------------------ what was known
def usual(x: np.ndarray, full: np.ndarray) -> np.ndarray:
    """The mean of x over earlier full days."""
    return ds.past_share_of_mean(np.where(full & np.isfinite(x), x, 0), full & np.isfinite(x))


def size_inputs(d: ds.Days, morning: dict, known_days: np.ndarray | None = None) -> dict:
    """For every day and time: PRICE_SIZE, the size that followed, what the two rivals lean on and the move itself.
    Only known_days (all full days unless given) are averaged over."""
    s = ds.shape(d)
    full = d.bars == ds.BARS_A_DAY
    past = full if known_days is None else full & known_days
    price = np.column_stack([s["open"], d.c])
    park = parkinson(d)
    shape = (d.n, len(nx.TIMES))
    X = np.full(shape + (len(PRICE_SIZE) + 1,), np.nan)
    v, recent, today = (np.full(shape, np.nan) for _ in range(3))
    tiny = 1e-12
    for i, k in enumerate(nx.TIMES):
        after = park[:, k:k + nx.AHEAD].sum(axis=1)
        v[:, i] = np.where(full, np.maximum(after, tiny), np.nan)
        u = usual(after, past)
        last15 = park[:, k - 3:k].sum(axis=1)
        so_far = park[:, :k].sum(axis=1)
        recent[:, i] = last15 / usual(last15, past)
        today[:, i] = so_far / usual(so_far, past)
        X[:, i] = np.column_stack([
            np.ones(d.n), np.log(u), np.log(3 * park[:, k - 1] + tiny), np.log(last15 + tiny),
            np.log(3 * park[:, max(k - 12, 0):k].mean(axis=1) + tiny), np.log(3 * so_far / k + tiny),
            np.log(morning["model"]), np.log(morning["vix"]), np.full(d.n, k / ds.BARS_A_DAY),
            np.full(d.n, (k / ds.BARS_A_DAY) ** 2)])
    X[~full] = np.nan
    return {"X": X, "v": v, "usual": np.exp(X[:, :, 1]), "recent": recent, "today": today,
            "ahead": np.log(price[:, [k + nx.AHEAD for k in nx.TIMES]] / price[:, list(nx.TIMES)])}


def desk_table(d: ds.Days, vix_by_day: dict, fut: dict, vix: np.ndarray, other: ds.Days) -> dict:
    """The desk inputs for calls and for size, the size outcome, and the two rival size forecasts."""
    s = ds.shape(d)
    m = ds.morning(d, s, np.array([vix_by_day.get(x, np.nan) for x in d.dates]))
    sigma = np.sqrt(m["model"])
    full = d.bars == ds.BARS_A_DAY
    price = np.column_stack([s["open"], d.c])
    opens, sizes_there = dict(zip(other.dates, other.o[:, 0])), dict(zip(other.dates, parkinson(other)))
    theirs = np.column_stack([np.array([opens.get(x, np.nan) for x in d.dates]), closes_on(other, d.dates)])
    park = parkinson(d)
    their_park = np.array([sizes_there.get(x, np.full(ds.BARS_A_DAY, np.nan)) for x in d.dates])
    basis = fut["close"] / d.c - 1
    before = ds.lag(s["close"])
    shape = (d.n, len(nx.TIMES))
    calls = np.full(shape + (len(DESK),), np.nan)
    Z = np.full(shape + (len(DESK_SIZE),), np.nan)
    tiny = 1e-12
    for i, k in enumerate(nx.TIMES):
        a = max(k - 4, 0)                                        # the bar that closed 15 minutes before the last one
        usual15 = np.sqrt(usual(np.log(price[:, k] / price[:, k - 3]) ** 2, full))
        volume15 = fut["volume"][:, k - 3:k].sum(axis=1)
        usual_volume15 = usual(volume15, full)
        usual_volume5 = usual(fut["volume"][:, k - 1], full)
        total = fut["volume"][:, :k].sum(axis=1)
        own5, own15 = (np.log(price[:, k] / price[:, k - n]) for n in (1, 3))
        their5, their15 = (np.log(theirs[:, k] / theirs[:, k - n]) for n in (1, 3))
        since = np.log(price[:, k] / before) / sigma
        with np.errstate(invalid="ignore", divide="ignore"):
            flow15 = fut["signed"][:, k - 3:k].sum(axis=1) / usual_volume15
            oi15 = fut["oi"][:, k - 1] / fut["oi"][:, a] - 1
            dbasis15 = (basis[:, k - 1] - basis[:, a]) / usual15
            vix15 = np.log(vix[:, k - 1] / vix[:, a])
            calls[:, i] = np.column_stack([
                fut["signed"][:, k - 1] / usual_volume5, flow15, fut["signed"][:, :k].sum(axis=1) / total,
                np.log(volume15 / usual_volume15), dbasis15, (basis[:, k - 1] - basis[:, 0]) / usual15,
                100 * oi15, 100 * (fut["oi"][:, k - 1] / fut["oi"][:, 0] - 1), (their5 - own5) / usual15,
                (their15 - own15) / usual15, 100 * vix15, 100 * np.log(vix[:, k - 1] / vix[:, 0]), since,
                since * (k >= 66)])

            Z[:, i] = np.column_stack([
                np.log(volume15 / usual_volume15), np.abs(flow15), 100 * np.abs(vix15),
                np.log(their_park[:, k - 3:k].sum(axis=1) + tiny), np.abs(dbasis15), 100 * np.abs(oi15)])
    calls[~full] = np.nan
    return {"calls": np.clip(calls, -CLIP, CLIP), "Z": np.clip(Z, -30, 30)} | size_inputs(d, m)


# ------------------------------------------------------------------ forecasts and scores
def fit_line(A: np.ndarray, b: np.ndarray) -> tuple[np.ndarray, float]:
    """The line's weights and the variance it leaves over."""
    beta = np.linalg.lstsq(A, b, rcond=None)[0]
    return beta, float(np.var(b - A @ beta))


def walk_line(X: np.ndarray, y: np.ndarray) -> np.ndarray:
    """exp of a line in logs fitted on earlier days, refitted every REFIT days."""
    out = np.full(y.shape, np.nan)
    ok = np.isfinite(X).all(axis=2)
    use = ok & np.isfinite(y)
    days_before = np.r_[0, np.cumsum(use.any(axis=1))][:-1]
    fitted = None
    for t in range(len(y)):
        if days_before[t] < ds.FIT_VARIANCE:
            continue
        if fitted is None or t % ds.REFIT == 0:
            fitted = fit_line(X[:t][use[:t]], y[:t][use[:t]])
        beta, spread = fitted
        out[t, ok[t]] = np.exp(X[t, ok[t]] @ beta + spread / 2)
    return out


def per_time(f: np.ndarray, actual: np.ndarray) -> np.ndarray:
    return np.column_stack([rescale(f[:, i], actual[:, i]) for i in range(f.shape[1])])


def lean(t: dict, ratio: str) -> np.ndarray:
    """The usual size leaned towards `ratio` by the weight that had scored best on earlier days, time by time."""
    out = np.full(t["v"].shape, np.nan)
    for i in range(t["v"].shape[1]):
        cands = np.stack([rescale(t["usual"][:, i] * (1 - w + w * t[ratio][:, i]), t["v"][:, i]) for w in WEIGHTS])
        out[:, i] = best_so_far(cands, t["v"][:, i])
    return out


def compare(reference: np.ndarray, mine: np.ndarray) -> dict:
    """reference and mine are losses, days x times, NaN where either has none."""
    at = np.isfinite(reference) & np.isfinite(mine)
    days = at.sum(axis=1) >= len(nx.TIMES) // 2
    if not days.any():
        return {"days": 0}
    at = at & days[:, None]
    gain = np.where(at, reference - mine, 0).sum(axis=1)[days] / at.sum(axis=1)[days]
    half = len(gain) // 2
    return {"days": int(days.sum()), "reference": float(reference[at].mean()), "model": float(mine[at].mean()),
            "gain": float(gain.mean()), "luck": newey_west_chance(gain),
            "first_half": float(gain[:half].mean()), "second_half": float(gain[half:].mean())}


def study(d: ds.Days, vix_by_day: dict, fut: dict, vix: np.ndarray, other: ds.Days) -> dict:
    extra = desk_table(d, vix_by_day, fut, vix, other)
    out = {}
    for name, delay, questions in (("", 0, nx.QUESTIONS), ("late ", 1, ("up",))):
        t = nx.table(d, vix_by_day, delay)
        both = np.concatenate([t["X"], extra["calls"]], axis=2)
        for q in questions:
            y = t["y"][q]
            desk, plain = nx.walk(both, y), nx.walk(t["X"], y)
            same = np.where(np.isfinite(desk), 1.0, np.nan)      # every comparison on the times Desk has
            loss = {"base": (t["base"][q] - y) ** 2 * same, "price": (plain - y) ** 2 * same, "desk": (desk - y) ** 2}
            at = np.isfinite(desk) & np.isfinite(y)
            out[name + q] = {
                "desk_over_base": compare(loss["base"], loss["desk"]), "desk_over_price": compare(loss["price"], loss["desk"]),
                "price_over_base": compare(loss["base"], loss["price"])}
            if at.any():
                low, high = np.quantile(desk[at], [0.1, 0.9])
                for tenth, pick in (("lowest_tenth", desk <= low), ("highest_tenth", desk >= high)):
                    out[name + q][tenth] = {"said": float(desk[at & pick].mean()), "happened": float(y[at & pick].mean())}

    v = extra["v"]
    said = {"recent": lean(extra, "recent"), "day": lean(extra, "today"),
            "price": per_time(walk_line(extra["X"], np.log(v)), v),
            "desk": per_time(walk_line(np.concatenate([extra["X"], extra["Z"]], axis=2), np.log(v)), v)}
    loss = {name: qlike(v, f) for name, f in said.items()}
    out["size"] = {"price_over_recent": compare(loss["recent"], loss["price"]),
                   "price_over_day": compare(loss["day"], loss["price"]),
                   "desk_over_price": compare(loss["price"], loss["desk"])}
    for name in ("price", "desk"):                               # how often the next move stayed inside what was said
        z = extra["ahead"] / np.sqrt(said[name])
        sd = np.column_stack([ds.past_scale(z[:, i]) for i in range(z.shape[1])]) * np.sqrt(said[name])
        at = np.isfinite(sd) & np.isfinite(extra["ahead"])
        out["size"][name + "_inside"] = {"1sd": float((np.abs(extra["ahead"])[at] <= sd[at]).mean()),
                                         "2sd": float((np.abs(extra["ahead"])[at] <= 2 * sd[at]).mean())}
    return out


def beats(result: dict, *path: str) -> bool:
    def at(symbol):
        r = result[symbol]
        for p in path:
            r = r[p]
        return r
    main = at("NIFTY")
    return bool(main["days"] and main["gain"] > 0 and main["luck"] < LUCK and main["first_half"] > 0
                and main["second_half"] > 0
                and all(not at(s)["days"] or at(s)["gain"] > 0 for s in ("BANKNIFTY", "SENSEX")))


def use(result: dict) -> dict:
    size = beats(result, "size", "price_over_recent") and beats(result, "size", "price_over_day")
    desk_up = all(beats(result, q, ref) for q in ("up", "late up") for ref in ("desk_over_base", "desk_over_price"))
    return {"size": ("desk" if beats(result, "size", "desk_over_price") else "price") if size else None,
            "up": "desk" if desk_up else "price",
            "directional": "desk" if beats(result, "directional", "desk_over_base") else None}


# ------------------------------------------------------------------ one run
def contracts(lake: Lake, market: str, symbol: str) -> dict:
    prefix = f"bars/market={market}/symbol={symbol}_FUT_"
    expiries = sorted({key[len(prefix):].split("/")[0] for key, _ in lake.store.list(prefix)})
    out = {}
    for e in expiries:
        t = lake.read_bars(market, f"{symbol}_FUT_{e}", "1m", START, CUT, hours=HOURS)
        if t.num_rows:
            out[date.fromisoformat(e)] = future_slots(t)
    return out


def run(lake: Lake) -> dict:
    vix, source = ds.vix_closes(lake)
    vix_days = ds.load(lake, "nse", "INDIAVIX")
    spot = {s: ds.load(lake, m, s) for m, s in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"))}
    out = {"vix_source": source}
    for market, symbol, other in (("nse", "NIFTY", "BANKNIFTY"), ("nse", "BANKNIFTY", "NIFTY"), ("bse", "SENSEX", "NIFTY")):
        d = spot[symbol]
        fut = front(contracts(lake, market, symbol), d.dates)
        out[symbol] = study(d, vix, fut, closes_on(vix_days, d.dates), spot[other])
        print(f"{symbol}: {json.dumps(_clean(out[symbol]))}", flush=True)
    out["use"] = use(out)
    print("Use:", json.dumps(out["use"]), flush=True)
    return out


if __name__ == "__main__":
    result = _clean(run(Lake.from_env()))
    with open(sys.argv[1], "w") as fh:
        json.dump(result, fh, allow_nan=False)
