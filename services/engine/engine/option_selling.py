"""Does selling Nifty and Bank Nifty options pay when the option market's implied move is bigger than the move
the app forecasts? Iron condor and short strangle, side by side. The rules below are written before any option
price outcome is read for this test. Changing one after a result has been seen makes a new try, which is counted.

Data      NSE's daily index F&O files in the lake (nse/fo_index), NIFTY and BANKNIFTY, sessions from 29 Dec 2014.
          Nothing on or after 18 Nov 2024 is read (the held back window runs to 9 Jul 2025 and stays unread).
          Sensex options trade on BSE and are not stored, so Sensex is not tested.
Forecast  The 15 minute size model cannot be rebuilt point in time for these years (it needs intraday bars the lake
          does not hold before 2020, and it forecasts 15 minutes, not days to expiry). In its place: HAR (Corsi, in
          logs, refitted every day on earlier days only, nextday.har_forecast) on each session's variance of the
          front month future: squared overnight gap plus the Garman Klass range estimate. HAR's way back from logs
          assumes small, normal errors, which a one day estimate does not have, so its level is set point in time:
          times the mean variance of the last 250 sessions over HAR's mean forecast for those same sessions. The
          forecast for the holding period is the number of stored sessions after entry up to and including expiry,
          times that next session forecast. Labelled "point in time HAR", never "the 15 minute model".
Implied   On the entry day, for the traded expiry: the forward F = K + C - P at the strike where call and put closes
          are nearest, using only strikes where both traded that day. Implied variance to expiry =
          (straddle at that strike / (sqrt(2/pi) x F)) squared.
Cycles    weekly : every option expiry once weekly expiries exist for the index (Bank Nifty from 2016, Nifty from
                   2019); entry at the close of the first session after the previous expiry, held to expiry.
          monthly: every futures expiry; entry at the close of the first session after the previous monthly expiry.
          One trade at a time per series, no overlap. The cycle is dropped (and counted) when the expiry day is not
          stored, a needed price is missing, or the forecast is not ready.
Entry     Close prices of the entry day, only strikes with at least one contract traded that day. Stops can only be
          checked once a day on this data; there is no stop: every trade is held to expiry and settled at the expiry
          day's closing level, read from the expiring options' last trades by put call parity.
Strikes   width move M = F x sqrt(width variance). Short call: traded strike above F nearest F + k M; short put: traded
          strike below F nearest F - k M. k in (1, 1.5, 2).
          width "forecast": width variance = the HAR holding forecast.
          width "fixed"   : width variance = sessions to expiry x the mean session variance of the last 250 sessions
                            (a plain, slow width that does not use today's forecast).
Condor    Long wings: traded call strike above the short call nearest it + 1 M; traded put strike below the short put
          nearest it - 1 M. Strangle: no wings.
Filter    "on": sell only when implied variance / HAR holding forecast > 1. "off": sell every cycle.
Costs     Zerodha's published option charges, December 2026, used for every year: brokerage Rs 20 an order, counted
          as 20/15 points a unit (15, the smallest lot either index had in these years, so this overstates it);
          STT 0.1% of premium sold; NSE transaction 0.03503% of premium turnover; SEBI Rs 10 a crore; GST 18% on
          brokerage, transaction and SEBI; stamp 0.003% of premium bought; STT 0.125% of the intrinsic value of
          long legs that expire in the money. Exercise is free. Slippage (an assumption): 1 point a leg for NIFTY,
          3 for BANKNIFTY, on entry only (expiry settles in cash, no exit trade). Stress: charges and slippage x2, x3; x0 is shown
          too, to see the edge before costs.
Capital   An assumption, per unit sold: strangle 15% of F; condor the wider wing's width in points. Each trade's
          return is its net points over that. Returns add up (no compounding).
Grid      index 2 x cycle 2 x structure 2 x k 3 x width 2 x filter 2 = 96 combinations, every one reported.
Metrics   total trades, win rate, profit factor, Sharpe (cycles not traded count as zero, scaled by cycles a year),
          return (sum of trade returns, %), max drawdown (of that sum, % points), trades a day (over sessions).
Tests     edge   : chance that the average trade return is not above zero (bootstrap of trades, 10,000), Holm over
                   all 96.
          filter : for filter "on", chance that as many cycles picked at random from the same series average as
                   much (10,000 draws), Holm over the 48 filtered combinations.
Pass      Selling pays (any combination): edge Holm chance < 5%; profit factor > 1 at x2 costs; total > 0 in both
          halves of its cycles; total > 0 without its best 5 trades; the same settings on the other index average
          above zero.
          The filter adds: the filtered combination passes "selling pays" and its filter Holm chance < 5%.
          The forecast strikes add: a "forecast" width combination passes "selling pays" and has a higher Sharpe
          than the same settings with "fixed" width.
Walk      For each index x cycle x structure, every calendar year from 2019: the one of its 12 settings (k, width,
forward   filter) with the best Sharpe on cycles that expired before that year (at least 20 trades) is traded that
          year. The years joined are reported with the same seven numbers.
Also      best 5 and best 10 trades' share of the total, worst trade, longest losing run; how often the filter is on.

Run: python -m engine.option_selling shape OUTPUT.json   counts only: cycles, drops, filter on rate. No P&L.
     python -m engine.option_selling run OUTPUT.json     the study. Prints totals only (this repository is public).
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from .lake import Lake
from .nextday import har_forecast

FIRST, CUT = date(2014, 12, 29), date(2024, 11, 18)
SYMBOLS = ("NIFTY", "BANKNIFTY")
CYCLES = ("weekly", "monthly")
STRUCTURES = ("condor", "strangle")
KS = (1.0, 1.5, 2.0)
WIDTHS = ("forecast", "fixed")
FILTERS = ("on", "off")
WING = 1.0
RATIO = 1.0
FIXED_PAST = 250
LOT_FLOOR = 15
SLIP = {"NIFTY": 1.0, "BANKNIFTY": 3.0}
STRESS = (1.0, 0.0, 2.0, 3.0)
STRANGLE_MARGIN = 0.15
DRAWS = 10_000
LUCK = 0.05
WF_FROM, WF_MIN = 2019, 20
FAR_DAYS = 45                     # option expiries further than this from a session are not read
ROOT = math.sqrt(2 / math.pi)
COLS = ["session_date", "instrument", "symbol", "expiry", "option_type", "strike", "open", "high", "low", "close",
        "settle", "volume", "open_interest", "change_in_oi"]


def combos() -> list[tuple]:
    return [(s, c, st, k, w, f) for s in SYMBOLS for c in CYCLES for st in STRUCTURES for k in KS for w in WIDTHS
            for f in FILTERS]


def name(combo: tuple) -> str:
    s, c, st, k, w, f = combo
    return f"{s} {c} {st}, short strikes {k:g} moves, {w} width, filter {f}"


# ------------------------------------------------------------------ reading
class Book:
    """One index's F&O rows, sorted by (day, expiry, strike), with slices for each (day, expiry) of options."""

    def __init__(self, fut: dict, day: np.ndarray, exp: np.ndarray, strike: np.ndarray, call: np.ndarray,
                 close: np.ndarray, settle: np.ndarray, volume: np.ndarray, oi: np.ndarray | None = None,
                 doi: np.ndarray | None = None):
        self.fut = fut                                  # {day: {expiry: (open, high, low, close)}}
        order = np.lexsort((call, strike, exp, day))
        self.day, self.exp, self.strike, self.call = day[order], exp[order], strike[order], call[order]
        self.close, self.settle, self.volume = close[order], settle[order], volume[order]
        self.oi = (oi if oi is not None else np.full(len(day), np.nan))[order]
        self.doi = (doi if doi is not None else np.full(len(day), np.nan))[order]
        self.slices: dict[tuple[int, int], slice] = {}
        if len(order):
            cut = np.flatnonzero((np.diff(self.day) != 0) | (np.diff(self.exp) != 0)) + 1
            starts, ends = np.r_[0, cut], np.r_[cut, len(order)]
            for a, z in zip(starts, ends):
                self.slices[(int(self.day[a]), int(self.exp[a]))] = slice(int(a), int(z))
        self.expiries = sorted({e for (_, e) in self.slices})

    def chain(self, day: int, expiry: int) -> dict | None:
        """{strike: {"C": (close, settle, volume, open interest, change in it), "P": (...)}} for one day and expiry."""
        sl = self.slices.get((day, expiry))
        if sl is None:
            return None
        out: dict[float, dict] = {}
        for k, c, cl, se, v, oi, doi in zip(self.strike[sl], self.call[sl], self.close[sl], self.settle[sl],
                                             self.volume[sl], self.oi[sl], self.doi[sl]):
            out.setdefault(float(k), {})["C" if c else "P"] = (float(cl), float(se), float(v), float(oi), float(doi))
        return out


def _num(t: pa.Table, col: str) -> np.ndarray:
    return np.asarray(pc.fill_null(t[col].cast(pa.float64()), math.nan).to_numpy(zero_copy_only=False), dtype=float)


def _days(t: pa.Table, col: str) -> np.ndarray:
    return np.asarray(t[col].cast(pa.int32()).to_numpy(zero_copy_only=False), dtype=np.int64)


def read_year(data: bytes, symbol: str) -> pa.Table:
    filters = [("symbol", "=", symbol), ("session_date", ">=", FIRST), ("session_date", "<", CUT)]
    return pq.read_table(io.BytesIO(data), columns=COLS, filters=filters)


def load(lake: Lake, symbol: str) -> Book:
    fut: dict[int, dict[int, tuple]] = {}
    parts = []
    for year in range(FIRST.year, CUT.year + 1):
        data = lake.store.get(f"nse/fo_index/year={year}/data.parquet")
        if data is None:
            raise SystemExit(f"nse/fo_index/year={year} is not stored")
        t = read_year(data, symbol)
        is_fut = np.array([x == "future" for x in t["instrument"].to_pylist()], dtype=bool)
        d, e = _days(t, "session_date"), _days(t, "expiry")
        o, h, l, c = (_num(t, k) for k in ("open", "high", "low", "close"))
        for i in np.flatnonzero(is_fut):
            fut.setdefault(int(d[i]), {})[int(e[i])] = (o[i], h[i], l[i], c[i])
        kind = t["option_type"].to_pylist()
        keep = (~is_fut) & np.array([x in ("CE", "PE") for x in kind], dtype=bool) & (e - d <= FAR_DAYS) & (e >= d)
        idx = np.flatnonzero(keep)
        parts.append((d[idx], e[idx], _num(t, "strike")[idx], np.array([kind[i] == "CE" for i in idx], dtype=bool),
                      c[idx], _num(t, "settle")[idx], _num(t, "volume")[idx], _num(t, "open_interest")[idx],
                      _num(t, "change_in_oi")[idx]))
    joined = [np.concatenate([p[i] for p in parts]) for i in range(9)]
    return Book(fut, *joined)


# ------------------------------------------------------------------ the forecast
def day_variances(book: Book) -> tuple[list[int], np.ndarray]:
    """(sessions, variance of each) from the front future: squared gap from the same contract's last close plus
    the Garman Klass range estimate. A session with no usable future gets the median of the 22 before it."""
    sessions = sorted(book.fut)
    var = np.full(len(sessions), np.nan)
    for i, d in enumerate(sessions):
        ahead = sorted(e for e, bar in book.fut[d].items() if e >= d and all(np.isfinite(bar)) and min(bar) > 0)
        if not ahead:
            continue
        o, h, l, c = book.fut[d][ahead[0]]
        v = 0.5 * math.log(h / l) ** 2 - (2 * math.log(2) - 1) * math.log(c / o) ** 2
        if i:
            prev = book.fut[sessions[i - 1]].get(ahead[0])
            if prev is not None and np.isfinite(prev[3]) and prev[3] > 0:
                v += math.log(o / prev[3]) ** 2
        var[i] = max(v, 1e-10)
    for i in np.flatnonzero(~np.isfinite(var)):
        past = var[max(0, i - 22):i]
        past = past[np.isfinite(past)]
        var[i] = float(np.median(past)) if len(past) else 1e-4
    return sessions, var


# ------------------------------------------------------------------ cycles
def cycles(book: Book, sessions: list[int]) -> dict[str, list[tuple[int, int]]]:
    """{cycle kind: [(entry session, expiry)]}. The entry is the first stored session after the previous expiry."""
    monthly = sorted({e for d in book.fut for e in book.fut[d]})
    every = book.expiries
    first_weekly = next((e for e in every if e not in set(monthly)), None)
    s = np.array(sessions)
    out: dict[str, list] = {"weekly": [], "monthly": []}
    for kind, chain in (("weekly", every), ("monthly", monthly)):
        for prev, e in zip(chain, chain[1:]):
            if kind == "weekly" and (first_weekly is None or e < first_weekly):
                continue
            j = int(np.searchsorted(s, prev, side="right"))
            if j < len(s) and s[j] <= e and e < (CUT - date(1970, 1, 1)).days:
                out[kind].append((int(s[j]), int(e)))
    return out


def forward(chain: dict) -> tuple[float, float] | None:
    """(forward, at the money straddle) from strikes where both call and put traded."""
    both = [(k, v["C"][0], v["P"][0]) for k, v in chain.items()
            if "C" in v and "P" in v and v["C"][2] > 0 and v["P"][2] > 0 and v["C"][0] > 0 and v["P"][0] > 0]
    if not both:
        return None
    k, c, p = min(both, key=lambda x: abs(x[1] - x[2]))
    return k + c - p, c + p


def final_price(chain: dict | None) -> float | None:
    """The expiry day's closing index level from the expiring options: K + C - P at their last trades, the median
    over strikes where both traded. (Their settle prices are not the intrinsic values in these files: a check
    against the futures, run 51834141628, found them off by hundreds of points.)"""
    if not chain:
        return None
    xs = [k + v["C"][0] - v["P"][0] for k, v in chain.items()
          if "C" in v and "P" in v and v["C"][2] > 0 and v["P"][2] > 0 and v["C"][0] > 0 and v["P"][0] > 0]
    return float(np.median(xs)) if xs else None


def pick(chain: dict, right: str, target: float, above: float | None = None, below: float | None = None):
    """The traded strike of one side nearest the target, strictly above / below a bound. (strike, close) or None."""
    got = [(k, v[right][0]) for k, v in chain.items() if right in v and v[right][2] > 0 and v[right][0] > 0
           and (above is None or k > above) and (below is None or k < below)]
    return min(got, key=lambda x: (abs(x[0] - target), x[0])) if got else None


def charges(sold: float, bought: float, legs: int, long_itm: float) -> float:
    """Points a unit: entry orders and the STT on in the money long legs at expiry."""
    turnover = sold + bought
    brokerage = legs * 20.0 / LOT_FLOOR
    exchange, sebi = 0.0003503 * turnover, 0.000001 * turnover
    return float(brokerage + exchange + sebi + 0.18 * (brokerage + exchange + sebi) + 0.001 * sold
                 + 0.00003 * bought + 0.00125 * long_itm)


def trade(chain: dict, F: float, width_var: float, k: float, structure: str, final: float) -> dict | None:
    M = F * math.sqrt(width_var)
    sc, sp = pick(chain, "C", F + k * M, above=F), pick(chain, "P", F - k * M, below=F)
    if sc is None or sp is None:
        return None
    legs = [("C", -1, *sc), ("P", -1, *sp)]
    if structure == "condor":
        wc, wp = pick(chain, "C", sc[0] + WING * M, above=sc[0]), pick(chain, "P", sp[0] - WING * M, below=sp[0])
        if wc is None or wp is None:
            return None
        legs += [("C", 1, *wc), ("P", 1, *wp)]
    sold = sum(p for _, side, _, p in legs if side < 0)
    bought = sum(p for _, side, _, p in legs if side > 0)
    value = lambda right, K: max(final - K, 0.0) if right == "C" else max(K - final, 0.0)
    gross = sold - bought - sum(-side * value(r, K) for r, side, K, _ in legs)
    long_itm = sum(value(r, K) for r, side, K, _ in legs if side > 0)
    margin = STRANGLE_MARGIN * F if structure == "strangle" else max(legs[2][2] - legs[0][2], legs[1][2] - legs[3][2])
    return {"gross": float(gross), "sold": float(sold), "bought": float(bought), "legs": len(legs),
            "long_itm": float(long_itm), "margin": float(margin),
            "distance": float(((sc[0] - F) + (F - sp[0])) / (2 * M)) if M > 0 else math.nan}


def net(t: dict, symbol: str, stress: float = 1.0) -> float:
    cost = charges(t["sold"], t["bought"], t["legs"], t["long_itm"]) + t["legs"] * SLIP[symbol]
    return t["gross"] - stress * cost


# ------------------------------------------------------------------ building every cycle
def build(book: Book, symbol: str) -> dict:
    sessions, var = day_variances(book)
    har = har_forecast(var)                              # har[i]: session i's variance, known after session i - 1
    pos = {d: i for i, d in enumerate(sessions)}
    out: dict = {"sessions": len(sessions), "first": sessions[0] if sessions else None,
                 "last": sessions[-1] if sessions else None}
    for kind, cyc in cycles(book, sessions).items():
        rows, dropped = [], {"expiry day not stored": 0, "forecast not ready": 0, "no traded at the money pair": 0,
                             "no final price": 0}
        for entry, expiry in cyc:
            if expiry not in pos:
                dropped["expiry day not stored"] += 1
                continue
            i, j = pos[entry], pos[expiry]
            h = j - i
            if h < 1 or i < FIXED_PAST or not np.isfinite(har[i + 1]):
                dropped["forecast not ready"] += 1
                continue
            chain = book.chain(entry, expiry)
            fw = forward(chain) if chain else None
            if fw is None:
                dropped["no traded at the money pair"] += 1
                continue
            final = final_price(book.chain(expiry, expiry))
            if final is None:
                dropped["no final price"] += 1
                continue
            F, straddle = fw
            past = slice(i - FIXED_PAST + 1, i + 1)
            known = np.isfinite(har[past])
            if known.sum() < FIXED_PAST // 2:
                dropped["forecast not ready"] += 1
                continue
            level = float(var[past][known].mean() / har[past][known].mean())
            fc = h * float(har[i + 1]) * level
            fixed = h * float(var[i - FIXED_PAST + 1:i + 1].mean())
            implied = (straddle / (ROOT * F)) ** 2
            row = {"entry": entry, "expiry": expiry, "sessions": h, "F": F, "implied": implied, "forecast": fc,
                   "fixed": fixed, "ratio": implied / fc, "final": final, "trades": {}}
            for st in STRUCTURES:
                for k in KS:
                    for w in WIDTHS:
                        row["trades"][(st, k, w)] = trade(chain, F, fc if w == "forecast" else fixed, k, st, final)
            rows.append(row)
        out[kind] = {"rows": rows, "dropped": dropped, "cycles": len(cyc)}
    return out


# ------------------------------------------------------------------ scoring
def holm(ps: list[float]) -> list[float]:
    n = len(ps)
    order = np.argsort(ps)
    out, worst = [1.0] * n, 0.0
    for rank, i in enumerate(order):
        worst = max(worst, min(1.0, (n - rank) * ps[i]))
        out[i] = worst
    return out


def seven(r: np.ndarray, taken: np.ndarray, years: float, sessions: int) -> dict:
    """r: each cycle's return (fraction), taken: whether it was traded. Cycles not traded earn zero."""
    t = r[taken]
    if not len(t):
        return {"total_trades": 0}
    every = np.where(taken, r, 0.0)
    path = np.r_[0.0, np.cumsum(every)]
    lost = -t[t < 0].sum()
    per_year = len(r) / years if years > 0 else math.nan
    sd = every.std()
    return {"total_trades": int(len(t)), "win_rate": float((t > 0).mean() * 100),
            "profit_factor": float(t[t > 0].sum() / lost) if lost > 0 else None,
            "sharpe": float(every.mean() / sd * math.sqrt(per_year)) if sd > 0 else None,
            "return_pct": float(path[-1] * 100),
            "max_drawdown_pct": float((np.maximum.accumulate(path) - path).max() * 100),
            "trades_per_day": float(len(t) / sessions) if sessions else None}


def extras(r: np.ndarray, taken: np.ndarray, dates: list[int]) -> dict:
    t = r[taken]
    if not len(t):
        return {}
    total = t.sum()
    best = np.sort(t)[::-1]
    run = longest = 0
    for x in t:
        run = run + 1 if x <= 0 else 0
        longest = max(longest, run)
    w = int(np.argmin(np.where(taken, r, np.inf)))
    share = lambda n: float(best[:n].sum() / total * 100) if total > 0 else None
    return {"best_5_share_pct": share(5), "best_10_share_pct": share(10),
            "without_best_5_pct": float((total - best[:5].sum()) * 100),
            "worst_trade_pct": float(t.min() * 100), "worst_trade_expiry": str(date.fromordinal(719163 + dates[w])),
            "longest_losing_run": int(longest)}


def boot_chance(t: np.ndarray, rng) -> float:
    if len(t) < 2:
        return 1.0
    means = t[rng.integers(0, len(t), (DRAWS, len(t)))].mean(axis=1)
    return float((means <= 0).mean())


def pick_chance(r_all: np.ndarray, taken: np.ndarray, rng) -> float:
    n = int(taken.sum())
    if n < 2 or n >= len(r_all):
        return 1.0
    mine = r_all[taken].mean()
    draws = np.array([r_all[rng.choice(len(r_all), n, replace=False)].mean() for _ in range(DRAWS)])
    return float((draws >= mine).mean())


def series(built: dict, combo: tuple, stress: float = 1.0):
    """(returns, taken, entry days, expiry days, sessions in span, years) for one combination."""
    s, c, st, k, w, f = combo
    rows = built[s][c]["rows"]
    r, taken, entries, exps = [], [], [], []
    for row in rows:
        tr = row["trades"][(st, k, w)]
        if tr is None or not tr["margin"] > 0:
            continue
        r.append(net(tr, s, stress) / tr["margin"])
        taken.append(f == "off" or row["ratio"] > RATIO)
        entries.append(row["entry"])
        exps.append(row["expiry"])
    r, taken = np.array(r), np.array(taken, dtype=bool)
    sessions = built[s]["session_days"]
    if not len(r):
        return r, taken, entries, exps, 0, 0.0
    span = [d for d in sessions if entries[0] <= d <= exps[-1]]
    return r, taken, entries, exps, len(span), (exps[-1] - entries[0]) / 365.25


def score(built: dict) -> dict:
    rng = np.random.default_rng(7)
    results = {}
    for combo in combos():
        r, taken, entries, exps, sessions, years = series(built, combo)
        res = {"combo": name(combo), "metrics": seven(r, taken, years, sessions), "extras": extras(r, taken, exps)}
        for x in STRESS[1:]:
            r2, *_ = series(built, combo, x)
            res[f"costs_x{x:g}"] = seven(r2, taken, years, sessions)
        half = len(r) // 2
        res["halves_pct"] = [float(np.where(taken, r, 0)[a].sum() * 100) for a in (slice(0, half), slice(half, None))]
        res["edge_chance"] = boot_chance(r[taken], rng)
        res["filter_chance"] = pick_chance(r, taken, rng) if combo[5] == "on" else None
        res["filter_on_share"] = float(taken.mean()) if len(taken) else None
        res["cycles"] = int(len(r))
        results[combo] = res
    keys = list(results)
    for key, p in zip(keys, holm([results[x]["edge_chance"] for x in keys])):
        results[key]["edge_holm"] = p
    on = [x for x in keys if x[5] == "on"]
    for key, p in zip(on, holm([results[x]["filter_chance"] for x in on])):
        results[key]["filter_holm"] = p
    for key in keys:
        s, c, st, k, w, f = key
        res = results[key]
        other = results[("BANKNIFTY" if s == "NIFTY" else "NIFTY", c, st, k, w, f)]
        m, x2, ex = res["metrics"], res["costs_x2"], res["extras"]
        om = other["metrics"]
        res["pays"] = bool(m.get("total_trades", 0) >= 10 and res["edge_holm"] < LUCK
                           and (x2.get("profit_factor") or 0) > 1 and all(h > 0 for h in res["halves_pct"])
                           and ex.get("without_best_5_pct", -1) > 0 and om.get("total_trades", 0) > 0
                           and om.get("return_pct", -1) > 0)
        res["filter_adds"] = bool(f == "on" and res["pays"] and res["filter_holm"] < LUCK)
        if w == "forecast":
            twin = results[(s, c, st, k, "fixed", f)]["metrics"]
            res["forecast_strikes_add"] = bool(res["pays"] and (m.get("sharpe") or -9) > (twin.get("sharpe") or -9))
    return results


def walk_forward(built: dict) -> dict:
    out = {}
    for s in SYMBOLS:
        for c in CYCLES:
            for st in STRUCTURES:
                family = [(s, c, st, k, w, f) for k in KS for w in WIDTHS for f in FILTERS]
                data = {x: series(built, x) for x in family}
                if not len(data[family[0]][0]):
                    continue
                years = sorted({date.fromordinal(719163 + e).year for x in family for e in data[x][3]})
                r_all, taken_all, exps_all, chosen = [], [], [], {}
                for y in [y for y in years if y >= WF_FROM]:
                    start = (date(y, 1, 1) - date(1970, 1, 1)).days
                    end = (date(y + 1, 1, 1) - date(1970, 1, 1)).days
                    best, best_sh = None, -math.inf
                    for x in family:
                        r, taken, entries, exps, _, _ = data[x]
                        before = np.array([e < start for e in exps], dtype=bool)
                        if not before.any() or int(taken[before].sum()) < WF_MIN:
                            continue
                        span = (max(e for e, b in zip(exps, before) if b) - entries[0]) / 365.25
                        sh = seven(r[before], taken[before], span, 1).get("sharpe")
                        if sh is not None and sh > best_sh:
                            best, best_sh = x, sh
                    if best is None:
                        continue
                    chosen[y] = name(best)
                    r, taken, entries, exps, _, _ = data[best]
                    inside = np.array([start <= e0 < end for e0 in entries], dtype=bool)
                    r_all += list(r[inside]); taken_all += list(taken[inside])
                    exps_all += [e for e, b in zip(exps, inside) if b]
                if not r_all:
                    continue
                r_all, taken_all = np.array(r_all), np.array(taken_all, dtype=bool)
                sessions = [d for d in built[s]["session_days"] if exps_all[0] - 40 <= d <= exps_all[-1]]
                yrs = len({date.fromordinal(719163 + e).year for e in exps_all})
                out[f"{s} {c} {st}"] = {"chosen_by_year": chosen,
                                        "metrics": seven(r_all, taken_all, max(yrs, 1), len(sessions)),
                                        "extras": extras(r_all, taken_all, exps_all)}
    return out


# ------------------------------------------------------------------ stages
def shape(built: dict) -> dict:
    out = {}
    for s in SYMBOLS:
        b = built[s]
        part = {"sessions": b["sessions"]}
        for c in CYCLES:
            rows = b[c]["rows"]
            ratio = np.array([r["ratio"] for r in rows])
            missing = {f"{st} {k:g} {w}": sum(r["trades"][(st, k, w)] is None for r in rows)
                       for st in STRUCTURES for k in KS for w in WIDTHS}
            dist = {f"{k:g} {w}": float(np.nanmedian([r["trades"][("strangle", k, w)]["distance"] for r in rows
                                                       if r["trades"][("strangle", k, w)]])) if rows else None
                    for k in KS for w in WIDTHS}
            part[c] = {"cycles": b[c]["cycles"], "usable": len(rows), "dropped": b[c]["dropped"],
                       "first_expiry": str(date.fromordinal(719163 + rows[0]["expiry"])) if rows else None,
                       "last_expiry": str(date.fromordinal(719163 + rows[-1]["expiry"])) if rows else None,
                       "median_sessions_held": float(np.median([r["sessions"] for r in rows])) if rows else None,
                       "filter_on_share": float((ratio > RATIO).mean()) if rows else None,
                       "ratio_quartiles": [float(q) for q in np.quantile(ratio, [0.25, 0.5, 0.75])] if rows else None,
                       "trades_missing": missing, "median_strike_distance_in_moves": dist}
        out[s] = part
    return out


def run(lake: Lake, stage: str) -> dict:
    built = {}
    for s in SYMBOLS:
        book = load(lake, s)
        built[s] = build(book, s)
        built[s]["session_days"] = sorted(book.fut)
        print(f"{s}: {built[s]['sessions']} sessions read", flush=True)
    if stage == "shape":
        return {"stage": "shape", "shape": shape(built)}
    results = score(built)
    return {"stage": "run", "shape": shape(built),
            "combinations": [results[x] for x in combos()], "walk_forward": walk_forward(built),
            "passing": {"selling_pays": [results[x]["combo"] for x in combos() if results[x]["pays"]],
                        "filter_adds": [results[x]["combo"] for x in combos() if results[x]["filter_adds"]],
                        "forecast_strikes_add": [results[x]["combo"] for x in combos()
                                                 if results[x].get("forecast_strikes_add")]}}


def _clean(x):
    if isinstance(x, dict):
        return {str(k): _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, (np.floating, float)):
        return None if not math.isfinite(float(x)) else round(float(x), 6)
    if isinstance(x, (np.integer,)):
        return int(x)
    if isinstance(x, np.bool_):
        return bool(x)
    return x


if __name__ == "__main__":
    stage, path = sys.argv[1], sys.argv[2]
    if stage not in ("shape", "run"):
        raise SystemExit("stage is shape or run")
    result = _clean(run(Lake.from_env(), stage))
    print(json.dumps(result if stage == "shape" else result["passing"]), flush=True)
    with open(path, "w") as fh:
        json.dump(result, fh, allow_nan=False)
