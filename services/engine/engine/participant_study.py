"""Does what FII, DII, Pro and Client hold or trade in index F&O say anything about the next session?

Written 25 December 2026, every rule fixed before any day is scored. The owner asked for leads in NSE's participant
data on Nifty, Bank Nifty and Sensex, and for a comparison with the next day ML model (nse_ml_study.py).

Data     NSE's participant wise open interest and trading volume files (all index contracts together, contracts
         counted), stored by nse_history.py. Prices: the near Nifty and Bank Nifty future from NSE's F&O file;
         Sensex from stored 1 minute BSE bars (09:15 to 15:30), made into daily open, high, low, close.
Timing   NSE publishes a day's participant files after the close. Inputs for day t come only from the files of day
         t and earlier, and every question starts at day t+1's open or later. Nothing of day t+1 is an input.
Not here FII and DII cash market buying and selling: NSE's own site shows only the latest day and keeps no history,
         so it cannot be tested from NSE's files. Sensex derivatives trade on BSE and are not in NSE's files.

Questions, all asked on the evening of day t, for each of NIFTY, BANKNIFTY and SENSEX:
  open to close   does day t+1 close above its open? (the one that can be traded on these files)
  gap             does day t+1 open above day t's close?
  five days       does day t+5 close above day t+1's open?
  size            log of day t+1's high less low over its open
  Futures: the near contract is the nearest expiry on or after the day asked about; every price of one question
  is taken from that one contract. Days are NSE's participant file days. Neighbours are at most 5 calendar days
  apart; five sessions ahead at most 12. A day that closes exactly at its open (or opens at the close) is left out.

Hypotheses, each a group of inputs. "Share" is (long - short) / (long + short) of index futures or options.
  H1 FII futures position   FII's futures share, and its rank among its last 250 sessions. FIIs are the largest
                            informed index futures holders; a crowded book may lead or may unwind.
  H2 FII futures flow       FII's futures share change over 1 and 5 sessions. New positions as information.
  H3 Client futures         Client's futures share rank (250) and 1 session change. Retail as the other side.
  H4 Pro futures            Pro's futures share and its 1 session change. Prop desks trade short term flow.
  H5 DII futures            DII's futures share and its 1 session change. Mostly hedgers.
  H6 Option positioning     1 session changes of FII's and Client's call share and put share. Hedging demand.
  H7 Activity               (volume file) FII's share of index futures volume, Client's share of index option
                            volume, log of total index option volume over its median of the last 60 sessions.
                            Participation shocks before volatile days.
  ALL line                  every input above in one line.
  ALL trees                 the same inputs in boosted trees (100 trees, depth 2, rate 0.05, 20 rows a leaf, as
                            ml.py). Yes or no questions only: the trees in ml.py fit only chances.
  ML (NIFTY only)           the 15 inputs of nse_ml_study.py, built by its own code, in the same line as the
                            hypotheses. This is the owner's next day ML model, refitted the same way, so both are
                            scored on the same footing. Dev days only, unless it passes.
Models   yes or no: a logistic line, ridge 10 on standardised inputs, Newton steps. Size: the ridge line of
         ml_study.py (penalty 10) on the plain inputs plus the group.
Rivals   yes or no: the past share of yes (one yes and one no added), and a logistic line on day t's return
         (close over the previous close of the same contract). Size: the plain model, a ridge line on the logs of
         day t's range, the mean of the last 5 and the last 22.
Fitting  walk forward: the first 750 usable rows of a try only teach; then a fit every 20 rows on every earlier
         row whose answer was known that evening (an answer h sessions ahead is known h sessions later).
Pass     yes or no, on the log loss: lower than both rivals over the scored days, lower than the past share in each
         half, and the larger of the two one sided Newey West chances (5 lags, 10 for five days) under 5% after
         Holm's correction over every try of the stage plus 7 earlier tries on these files (nse_ml_study.py 4,
         nse_ml_retry.py 3). Size: squared error below the plain model, below it in each half, chance as above.
Noise    for each index and question, the answers are shuffled in blocks of 20 days, 50 times, and every line
floor    (H1 to H7 and ALL line) is fitted again: the best gain any of them shows when there is no link, against
         the best gain seen.
Trade    information only, open to close: buy at t+1's open when the chance of yes is above the past share, sell
         otherwise, out at the close, 0.053% a round trip (as nse_ml_study.py). The seven figures, and always buy.
Accuracy shown for every yes or no try: how often a chance above one half was right, and the Brier score.
Stages   "dev": 26 Dec 2014 to 14 Nov 2024, read before by nse_ml_study.py (reused). Scored from row 750.
         "new": 10 Jul 2025 to 31 Dec 2026, only for tries that pass dev, fitted on everything earlier, scored from
         the 20th session of that span. Prices on these days were read before by FORECAST_CHECK and MODEL_FIX:
         reused. 18 Nov 2024 to 9 Jul 2025 is never read: no file is asked for those days.

Hints    (added 26 Dec 2026 after the dev run, which passed nothing; the owner asked for this check) three tries
         picked after looking at dev results, so this is exploratory, not proof:
           BANKNIFTY | gap | H6 Option positioning      (raw chance 4.6%, beat all 50 shuffles)
           NIFTY | size | H5 DII futures                 (raw 0.1%, 11% after correction)
           NIFTY | size | ML (nse_ml_study inputs)       (error 0.93 of plain, raw 1.0%)
         Scored once on the "new" span exactly as "new" above (fitted on every earlier day, scored from the 20th
         session), Holm over these 3 tries only, same pass rule. The ML inputs on new days are built by
         nse_ml_study.py's own functions (positions, market, table) on files read with the same columns and filters
         as its load(), which itself refuses days after 13 Nov 2024. Nothing else changes.
         Run: python -m engine.participant_study hints OUTPUT.json

Prints counts, rates and scores only: NSE's files are licensed for private research, and this repository's logs
are public. Run: python -m engine.participant_study OUTPUT.json
"""
from __future__ import annotations

import io
import json
import math
import sys
from datetime import date, timedelta

import numpy as np
import pyarrow.parquet as pq

from .forecasting.evaluation import clean, holm
from .lake import Lake
from .ml import BoostedTrees
from .vol_study import newey_west_chance

DEV = (date(2014, 12, 26), date(2024, 11, 14))
NEW = (date(2025, 7, 10), date(2026, 12, 31))
HELD = (date(2024, 11, 18), date(2025, 7, 9))
INDICES = ("NIFTY", "BANKNIFTY", "SENSEX")
WHO = ("FII", "DII", "PRO", "CLIENT")
HOURS = "09:15-15:30 Asia/Kolkata"
QUESTIONS = {"open to close": 1, "gap": 1, "five days": 5, "size": 1}     # sessions until the answer is known
TRAIN, REFIT, RIDGE, COST = 750, 20, 10.0, 0.00053
EARLIER_TRIES, PASS = 7, 0.05
SHUFFLES, BLOCK, NEW_WARM = 50, 20, 20
FAR, FAR5 = 5, 12
TREES = dict(trees=100, depth=2, learning_rate=0.05, min_leaf=20)
GROUPS = {
    "H1 FII futures position": ("fii share", "fii share rank"),
    "H2 FII futures flow": ("fii change", "fii change 5"),
    "H3 Client futures": ("client share rank", "client change"),
    "H4 Pro futures": ("pro share", "pro change"),
    "H5 DII futures": ("dii share", "dii change"),
    "H6 Option positioning": ("fii call change", "fii put change", "client call change", "client put change"),
    "H7 Activity": ("fii futures volume share", "client option volume share", "option volume surge"),
}
ALL = tuple(dict.fromkeys(f for g in GROUPS.values() for f in g))
PCOLS = ["session_date", "report", "client_type", "future_index_long", "future_index_short", "option_index_call_long",
         "option_index_call_short", "option_index_put_long", "option_index_put_short"]


# ------------------------------------------------------------------ copied from ml_study.py (importing it loads the API)
def ridge(X: np.ndarray, y: np.ndarray, new: np.ndarray, penalty: float = RIDGE) -> np.ndarray:
    mean, spread = X.mean(axis=0), X.std(axis=0)
    spread = np.where(spread > 0, spread, 1.0)
    Z = (X - mean) / spread
    weights = np.linalg.solve(Z.T @ Z + penalty * np.eye(Z.shape[1]), Z.T @ (y - y.mean()))
    return y.mean() + ((new - mean) / spread) @ weights


def trades(net_points: np.ndarray, prices: np.ndarray, sessions: int) -> dict:
    """The seven backtest figures for one trade a row, returns on the price at entry, no leverage."""
    r = net_points / prices
    wins, losses = r[r > 0].sum(), -r[r < 0].sum()
    curve = np.r_[0.0, np.cumsum(r)]
    return {"trades": len(r), "win_rate": float((r > 0).mean()), "profit_factor": float(wins / losses) if losses > 0 else None,
            "sharpe": float(r.mean() / r.std(ddof=1) * math.sqrt(252)) if len(r) > 1 and r.std() > 0 else None,
            "return": float(r.sum()), "max_drawdown": float((np.maximum.accumulate(curve) - curve).max()),
            "trades_per_session": len(r) / sessions if sessions else None, "points": float(net_points.sum())}


# ------------------------------------------------------------------ reading
def _check_span(a: date, b: date) -> None:
    if a <= HELD[1] and b >= HELD[0]:
        raise SystemExit("the held back window is never read")


def _parquet(lake: Lake, key: str, columns: list[str], filters: list) -> list[dict]:
    data = lake.store.get(key)
    if data is None:
        return []
    return pq.read_table(io.BytesIO(data), columns=columns, filters=filters).to_pylist()


def load_people(lake: Lake, spans) -> dict:
    """{report: {day: {who: row}}} for the spans only."""
    out = {"oi": {}, "volume": {}}
    for a, b in spans:
        _check_span(a, b)
        for r in _parquet(lake, "nse/participant/data.parquet", PCOLS,
                          [("session_date", ">=", a), ("session_date", "<=", b)]):
            if r["report"] in out:
                out[r["report"]].setdefault(r["session_date"], {})[r["client_type"]] = r
    return out


def load_futures(lake: Lake, symbol: str, spans) -> dict:
    """{day: {expiry: (open, high, low, close)}} for the index's futures."""
    out: dict = {}
    cols = ["session_date", "instrument", "symbol", "expiry", "open", "high", "low", "close"]
    for a, b in spans:
        _check_span(a, b)
        f = [("session_date", ">=", a), ("session_date", "<=", b), ("symbol", "=", symbol), ("instrument", "=", "future")]
        for year in range(a.year, b.year + 1):
            for r in _parquet(lake, f"nse/fo_index/year={year}/data.parquet", cols, f):
                bar = (r["open"], r["high"], r["low"], r["close"])
                if all(v is not None and v > 0 for v in bar):
                    out.setdefault(r["session_date"], {})[r["expiry"]] = bar
    return out


def load_sensex(lake: Lake, spans) -> tuple[dict, str]:
    """{day: {None: (open, high, low, close)}} from stored BSE minute bars."""
    out: dict = {}
    for a, b in spans:
        _check_span(a, b)
        try:
            t = lake.read_bars("bse", "SENSEX", "1m", f"{a}T00:00:00+00:00", f"{b + timedelta(days=1)}T00:00:00+00:00",
                               hours=HOURS)
        except Exception as e:                                   # not stored: Sensex is not run
            return {}, f"not read: {type(e).__name__}"
        t = t.sort_by("ts")
        days = t["session_date"].to_pylist()
        o, h, l, c = (np.asarray(t[k].to_numpy(zero_copy_only=False), dtype=float) for k in ("open", "high", "low", "close"))
        if not days:
            continue
        cut = [0] + [i for i in range(1, len(days)) if days[i] != days[i - 1]] + [len(days)]
        for s, e in zip(cut[:-1], cut[1:]):
            if e - s >= 300:                                     # a nearly full session
                out[days[s]] = {None: (o[s], float(h[s:e].max()), float(l[s:e].min()), c[e - 1])}
    return out, "stored BSE minute bars"


# ------------------------------------------------------------------ prices and questions
def _key(bars: dict, day: date):
    """The contract a question about `day` uses: the nearest expiry on or after it (None for an index)."""
    row = bars.get(day, {})
    if None in row:
        return None, True
    keys = sorted(k for k in row if k >= day)
    return (keys[0], True) if keys else (None, False)


def questions(dates: list, bars: dict) -> dict:
    """For each row t: the four answers, the trade's move and open, the plain inputs and day t's return."""
    n = len(dates)
    out = {k: np.full(n, np.nan) for k in ("open to close", "gap", "five days", "size", "move", "open", "return")}
    plain = np.full((n, 3), np.nan)
    ranges = np.full(n, np.nan)

    def bar(day, key):
        return bars.get(day, {}).get(key)

    for t in range(n):
        k, ok = _key(bars, dates[t])
        b = bar(dates[t], k) if ok else None
        if b:
            ranges[t] = (b[1] - b[2]) / b[0] if b[1] > b[2] else np.nan
        if t > 0 and (dates[t] - dates[t - 1]).days <= FAR and b:
            prev = bar(dates[t - 1], k)
            if prev:
                out["return"][t] = b[3] / prev[3] - 1
        if t >= 22:
            r = ranges[t - 21:t + 1]
            if np.isfinite(r).all() and (r > 0).all():
                plain[t] = np.log([r[-1], r[-5:].mean(), r.mean()])
        if t + 1 >= n or (dates[t + 1] - dates[t]).days > FAR:
            continue
        k1, ok1 = _key(bars, dates[t + 1])
        nb = bar(dates[t + 1], k1) if ok1 else None
        if not nb:
            continue
        o, h, l, c = nb
        if c != o:
            out["open to close"][t] = float(c > o)
        out["move"][t], out["open"][t] = c - o, o
        if h > l:
            out["size"][t] = math.log((h - l) / o)
        before = bar(dates[t], k1)
        if before and before[3] != o:
            out["gap"][t] = float(o > before[3])
        if t + 5 < n and (dates[t + 5] - dates[t]).days <= FAR5:
            k5, ok5 = _key(bars, dates[t + 5])
            first, last = (bar(dates[t + 1], k5), bar(dates[t + 5], k5)) if ok5 else (None, None)
            if first and last and last[3] != first[0]:
                out["five days"][t] = float(last[3] > first[0])
    out["plain"] = plain
    return out


# ------------------------------------------------------------------ inputs from the participant files
def share(row: dict | None, long: str, short: str) -> float:
    if not row:
        return math.nan
    a, b = row.get(long), row.get(short)
    return (a - b) / (a + b) if a is not None and b is not None and a + b > 0 else math.nan


def trailing_rank(x: np.ndarray, w: int = 250, least: int = 60) -> np.ndarray:
    """Share of the last `w` earlier values below today's, today not among them."""
    out = np.full(len(x), np.nan)
    for t in range(len(x)):
        past = x[max(0, t - w):t]
        past = past[np.isfinite(past)]
        if len(past) >= least and np.isfinite(x[t]):
            out[t] = float((past < x[t]).mean())
    return out


def trailing_median(x: np.ndarray, w: int = 60, least: int = 40) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(len(x)):
        past = x[max(0, t - w):t]
        past = past[np.isfinite(past)]
        if len(past) >= least:
            out[t] = float(np.median(past))
    return out


def inputs(dates: list, people: dict) -> dict:
    """Every input, one value a row, from day t's files and earlier ones only."""
    oi, vol = people["oi"], people["volume"]
    n = len(dates)
    lvl = {w: np.array([share(oi.get(d, {}).get(w), "future_index_long", "future_index_short") for d in dates])
           for w in WHO}
    opt = {(w, k): np.array([share(oi.get(d, {}).get(w), f"option_index_{k}_long", f"option_index_{k}_short")
                             for d in dates]) for w in ("FII", "CLIENT") for k in ("call", "put")}
    gap1 = np.array([False] + [(dates[i] - dates[i - 1]).days <= FAR for i in range(1, n)])
    gap5 = np.array([i >= 5 and (dates[i] - dates[i - 5]).days <= FAR5 for i in range(n)])

    def change(x, k, ok):
        out = np.full(n, np.nan)
        out[k:] = x[k:] - x[:-k]
        return np.where(ok, out, np.nan)

    f = {"fii share": lvl["FII"], "fii share rank": trailing_rank(lvl["FII"]),
         "fii change": change(lvl["FII"], 1, gap1), "fii change 5": change(lvl["FII"], 5, gap5),
         "client share rank": trailing_rank(lvl["CLIENT"]), "client change": change(lvl["CLIENT"], 1, gap1),
         "pro share": lvl["PRO"], "pro change": change(lvl["PRO"], 1, gap1),
         "dii share": lvl["DII"], "dii change": change(lvl["DII"], 1, gap1)}
    for (w, k), x in opt.items():
        f[f"{w.lower()} {k} change"] = change(x, 1, gap1)

    def total(row, keys):
        if not row:
            return math.nan
        v = [row.get(k) for k in keys]
        return float(sum(v)) if all(x is not None for x in v) else math.nan

    fut = ("future_index_long", "future_index_short")
    opts = ("option_index_call_long", "option_index_call_short", "option_index_put_long", "option_index_put_short")
    fii_f = np.array([total(vol.get(d, {}).get("FII"), fut) for d in dates])
    all_f = np.array([total(vol.get(d, {}).get("TOTAL"), fut) for d in dates])
    cl_o = np.array([total(vol.get(d, {}).get("CLIENT"), opts) for d in dates])
    all_o = np.array([total(vol.get(d, {}).get("TOTAL"), opts) for d in dates])
    with np.errstate(divide="ignore", invalid="ignore"):
        f["fii futures volume share"] = np.where(all_f > 0, fii_f / all_f, np.nan)
        f["client option volume share"] = np.where(all_o > 0, cl_o / all_o, np.nan)
        lo = np.where(all_o > 0, np.log(all_o), np.nan)
        f["option volume surge"] = lo - trailing_median(lo)
    return f


def _ml_load(lake: Lake, a: date, b: date) -> tuple[dict, dict]:
    """nse_ml_study.load's reading for one span: the same columns and filters, without its date lock."""
    from . import nse_ml_study as ml
    _check_span(a, b)
    if b <= ml.LAST:
        return ml.load(lake, a, b)
    span = [("session_date", ">=", a), ("session_date", "<=", b)]
    people: dict = {}
    cols = ["session_date", "client_type", "future_index_long", "future_index_short", "option_index_call_long",
            "option_index_call_short", "option_index_put_long", "option_index_put_short"]
    for r in ml._table(lake, "nse/participant/data.parquet", cols, span + [("report", "=", "oi")]):
        people.setdefault(r["session_date"], {})[r["client_type"]] = r
    days: dict = {}
    for year in range(a.year, b.year + 1):
        if lake.store.get(f"nse/fo_index/year={year}/data.parquet") is None:
            continue
        for r in ml._table(lake, f"nse/fo_index/year={year}/data.parquet", ml.FO, span + [("symbol", "=", "NIFTY")]):
            d = days.setdefault(r["session_date"], {"futures": {}, "options": {}})
            oi = r["open_interest"] or 0.0
            if r["instrument"] == "future":
                d["futures"][r["expiry"]] = (r["open"], r["high"], r["low"], r["close"], oi)
            elif r["option_type"] in ("CE", "PE"):
                d["options"].setdefault(r["expiry"], {})[(r["option_type"], r["strike"])] = oi
    return people, days


def ml_inputs(lake: Lake, dates: list, spans=(DEV,)) -> np.ndarray:
    """nse_ml_study.py's 15 inputs by its own code, one row per date (NaN where it has none), each span apart."""
    from . import nse_ml_study as ml
    by: dict = {}
    for a, b in spans:
        b = min(b, ml.LAST) if a <= ml.LAST else b
        people, days = _ml_load(lake, a, b)
        rows, _ = ml.table(people, days)
        by |= {r["date"]: r["x"] for r in rows}
    return np.array([by.get(d, [math.nan] * len(ml.FEATURES)) for d in dates], dtype=float)


# ------------------------------------------------------------------ models
def logistic_fit(X: np.ndarray, y: np.ndarray, penalty: float = RIDGE, iters: int = 30):
    mu, sd = X.mean(axis=0), X.std(axis=0)
    sd = np.where(sd > 0, sd, 1.0)
    Z = np.column_stack([np.ones(len(X)), (X - mu) / sd])
    w = np.zeros(Z.shape[1])
    pen = np.full(Z.shape[1], penalty)
    pen[0] = 1e-6
    for _ in range(iters):
        p = 1 / (1 + np.exp(-np.clip(Z @ w, -35, 35)))
        g = Z.T @ (p - y) + pen * w
        H = (Z * (p * (1 - p))[:, None]).T @ Z + np.diag(pen)
        step = np.linalg.solve(H, g)
        w -= step
        if np.abs(step).max() < 1e-8:
            break
    return mu, sd, w


def logistic_predict(model, X: np.ndarray) -> np.ndarray:
    mu, sd, w = model
    Z = np.column_stack([np.ones(len(X)), (X - mu) / sd])
    return 1 / (1 + np.exp(-np.clip(Z @ w, -35, 35)))


def _fit_predict(kind: str, X, y, new):
    if kind == "line":
        return logistic_predict(logistic_fit(X, y), new)
    if kind == "trees":
        return np.clip(BoostedTrees(X, y, **TREES).predict(new), 0.01, 0.99)
    if kind == "ridge":
        return ridge(X, y, new)
    raise ValueError(kind)


def walk(X: np.ndarray, y: np.ndarray, pos: np.ndarray, h: int, kind: str, first: int) -> np.ndarray:
    """Forecasts for rows `first` on. A fit for the block starting at row a uses rows j with pos[j] <= pos[a] - h."""
    out = np.full(len(y), np.nan)
    for a in range(first, len(y), REFIT):
        use = pos <= pos[a] - h
        use[a:] = False
        if use.sum() < 100:
            continue
        rows = slice(a, min(a + REFIT, len(y)))
        out[rows] = _fit_predict(kind, X[use], y[use], X[rows])
    return out


def past_share(y: np.ndarray, pos: np.ndarray, h: int) -> np.ndarray:
    out = np.full(len(y), np.nan)
    for t in range(len(y)):
        known = y[:t][pos[:t] <= pos[t] - h]
        out[t] = (known.sum() + 1) / (len(known) + 2)
    return out


def log_loss(p: np.ndarray, y: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return -(y * np.log(p) + (1 - y) * np.log(1 - p))


def _gains(gain: np.ndarray, lags: int) -> dict:
    half = len(gain) // 2
    return {"gain": float(gain.mean()), "first half": float(gain[:half].mean()), "second half": float(gain[half:].mean()),
            "chance": newey_west_chance(gain, lags)}


def calibration(p: np.ndarray, y: np.ndarray, bins: int = 5) -> list:
    edges = np.quantile(p, np.linspace(0, 1, bins + 1))
    out = []
    for i in range(bins):
        m = (p >= edges[i]) & ((p <= edges[i + 1]) if i == bins - 1 else (p < edges[i + 1]))
        if m.sum():
            out.append({"count": int(m.sum()), "said": float(p[m].mean()), "happened": float(y[m].mean())})
    return out


# ------------------------------------------------------------------ one try
def score_try(X: np.ndarray, q: dict, question: str, kind: str, dates: list, scored: np.ndarray, first_fit: int | None,
              move=None, open_=None) -> dict:
    """Fit and score one group on one question. `scored` says which rows count; rows lacking anything are left out."""
    h = QUESTIONS[question]
    y = q[question]
    ret = q["return"]
    size = question == "size"
    P = q["plain"]
    need = np.isfinite(y) & np.isfinite(X).all(axis=1)
    need &= np.isfinite(P).all(axis=1) if size else np.isfinite(ret)
    idx = np.flatnonzero(need)
    out = {"usable": int(len(idx))}
    if len(idx) <= TRAIN + REFIT:
        return out | {"passes": False, "chance": 1.0, "note": "too few rows"}
    pos = idx.astype(float)
    yy, XX = y[idx], X[idx]
    first = TRAIN if first_fit is None else int(np.searchsorted(idx, first_fit))
    sc = scored[idx] & (np.arange(len(idx)) >= first)
    lags = 10 if h == 5 else 5
    if size:
        plain = walk(P[idx], yy, pos, h, "ridge", first)
        mine = walk(np.column_stack([P[idx], XX]), yy, pos, h, "ridge", first)
        ok = sc & np.isfinite(plain) & np.isfinite(mine)
        g = (plain[ok] - yy[ok]) ** 2 - (mine[ok] - yy[ok]) ** 2
        base_err = float(np.mean((plain[ok] - yy[ok]) ** 2))
        out |= {"days": int(ok.sum()), "from": dates[idx[ok][0]].isoformat(), "to": dates[idx[ok][-1]].isoformat(),
                "vs plain": _gains(g, lags), "error share of plain": float(np.mean((mine[ok] - yy[ok]) ** 2) / base_err)}
        v = out["vs plain"]
        out["chance"] = v["chance"]
        out["beats"] = bool(v["gain"] > 0 and v["first half"] > 0 and v["second half"] > 0)
        return out
    p = walk(XX, yy, pos, h, kind, first)
    base = past_share(yy, pos, h)
    today = walk(ret[idx][:, None], yy, pos, h, "line", first)
    ok = sc & np.isfinite(p) & np.isfinite(today)
    lp, lb, lt = log_loss(p[ok], yy[ok]), log_loss(base[ok], yy[ok]), log_loss(today[ok], yy[ok])
    vb, vt = _gains(lb - lp, lags), _gains(lt - lp, lags)
    yo = yy[ok]
    out |= {"days": int(ok.sum()), "from": dates[idx[ok][0]].isoformat(), "to": dates[idx[ok][-1]].isoformat(),
            "yes share": float(yo.mean()), "log loss": float(lp.mean()), "log loss past share": float(lb.mean()),
            "log loss today rule": float(lt.mean()), "vs past share": vb, "vs today rule": vt,
            "right": float(((p[ok] > 0.5) == (yo > 0.5)).mean()), "right, always the usual side": float(max(yo.mean(), 1 - yo.mean())),
            "brier": float(np.mean((p[ok] - yo) ** 2)), "brier past share": float(np.mean((base[ok] - yo) ** 2)),
            "calibration": calibration(p[ok], yo)}
    out["chance"] = max(vb["chance"], vt["chance"])
    out["beats"] = bool(vb["gain"] > 0 and vt["gain"] > 0 and vb["first half"] > 0 and vb["second half"] > 0)
    if question == "open to close" and move is not None:
        m, o = move[idx][ok], open_[idx][ok]
        call = np.where(p[ok] > base[ok], 1.0, -1.0)
        n = len(m)
        out["trade"] = trades(call * m - COST * o, o, n) | {"buys": int((call > 0).sum())}
        out["always buy"] = trades(m - COST * o, o, n)
    return out


def noise_floor(F: dict, q: dict, question: str, dates: list, scored: np.ndarray, seen: float,
                shuffles: int = SHUFFLES, seed: int = 0) -> dict:
    """Best gain of the line tries when the answers are moved to other days in blocks of 20."""
    rng = np.random.default_rng(seed)
    n = len(dates)
    blocks = [np.arange(a, min(a + BLOCK, n)) for a in range(0, n, BLOCK)]
    best = []
    for _ in range(shuffles):
        order = np.concatenate([blocks[i] for i in rng.permutation(len(blocks))])
        qq = dict(q)
        qq[question] = q[question][order]
        top = -math.inf
        for cols in list(GROUPS.values()) + [ALL]:
            r = score_try(np.column_stack([F[c] for c in cols]), qq, question, "line", dates, scored, None)
            g = r.get("vs plain" if question == "size" else "vs past share", {}).get("gain")
            if g is not None:
                top = max(top, g)
        best.append(top)
    best = np.array(best)
    return {"best seen": seen, "shuffles": shuffles, "null median": float(np.median(best)),
            "null 95th": float(np.quantile(best, 0.95)), "share at or above seen": float((best >= seen - 1e-12).mean())}


# ------------------------------------------------------------------ the run
def tries_for(name: str, ml: np.ndarray | None) -> list:
    out = [(g, cols, "line") for g, cols in GROUPS.items()] + [("ALL line", ALL, "line"), ("ALL trees", ALL, "trees")]
    if name == "NIFTY" and ml is not None:
        out.append(("ML (nse_ml_study inputs)", None, "line"))
    return out


def run_stage(dates, F, Q, ml, scored, first_fit, only=None) -> dict:
    results = {}
    for name, q in Q.items():
        for question in QUESTIONS:
            for label, cols, kind in tries_for(name, ml):
                if kind == "trees" and question == "size":
                    continue
                key = f"{name} | {question} | {label}"
                if only is not None and key not in only:
                    continue
                X = ml if cols is None else np.column_stack([F[c] for c in cols])
                results[key] = score_try(X, q, question, kind, dates, scored, first_fit, q["move"], q["open"])
    return results


def mark(results: dict, earlier: int) -> None:
    keys = list(results)
    adj = holm([results[k].get("chance", 1.0) for k in keys] + [1.0] * earlier)
    for k, a in zip(keys, adj):
        results[k]["chance after correction"] = a
        results[k]["passes"] = bool(results[k].get("beats") and a < PASS)


HINTS = ("BANKNIFTY | gap | H6 Option positioning", "NIFTY | size | H5 DII futures",
         "NIFTY | size | ML (nse_ml_study inputs)")


def build(lake: Lake, spans, with_ml: bool):
    people = load_people(lake, spans)
    dates = sorted(d for d, rows in people["oi"].items() if all(w in rows for w in WHO))
    F = inputs(dates, people)
    bars = {s: load_futures(lake, s, spans) for s in ("NIFTY", "BANKNIFTY")}
    bars["SENSEX"], source = load_sensex(lake, spans)
    Q = {s: questions(dates, bars[s]) for s in INDICES if bars[s]}
    ml = ml_inputs(lake, dates, spans) if with_ml else None
    return dates, F, Q, ml, {"sensex": source, "price days": {s: len(bars[s]) for s in INDICES}}


def study(lake: Lake, shuffles: int = SHUFFLES) -> dict:
    # dev: only the dev span is asked for from any file
    dates, F, Q, ml, info = build(lake, (DEV,), True)
    every = np.ones(len(dates), dtype=bool)
    out = {"dev participant days": len(dates), "first": dates[0].isoformat(), "last": dates[-1].isoformat(),
           "indices": list(Q), **info, "inputs present": {k: int(np.isfinite(v).sum()) for k, v in F.items()},
           "ml rows": int(np.isfinite(ml).all(axis=1).sum())}
    dev = run_stage(dates, F, Q, ml, every, None)
    mark(dev, EARLIER_TRIES)
    floor = {}
    for name, q in Q.items():
        for question in QUESTIONS:
            seen = max((r.get("vs plain" if question == "size" else "vs past share", {}).get("gain", -math.inf)
                        for k, r in dev.items() if k.startswith(f"{name} | {question} |") and "ALL trees" not in k
                        and "ML" not in k), default=-math.inf)
            floor[f"{name} | {question}"] = noise_floor(F, q, question, dates, every, seen, shuffles)
    carried = [k for k, r in dev.items() if r["passes"]]
    out |= {"dev tries": len(dev), "earlier tries counted": EARLIER_TRIES, "dev passes": carried, "dev": dev,
            "noise floor": floor}
    if carried:
        # new: read only now, and only for the tries that passed; fits use every earlier day
        dates, F, Q, _, info = build(lake, (DEV, NEW), False)
        d = np.array(dates)
        start = int(np.searchsorted(d, NEW[0])) + NEW_WARM
        new = run_stage(dates, F, Q, None, d >= dates[min(start, len(dates) - 1)], start, set(carried))
        mark(new, 0)
        out |= {"new participant days": int((d >= NEW[0]).sum()), "new info": info, "new": new,
                "new passes": [k for k, r in new.items() if r["passes"]]}
    return out


def hints(lake: Lake) -> dict:
    dates, F, Q, ml, info = build(lake, (DEV, NEW), True)
    d = np.array(dates)
    start = int(np.searchsorted(d, NEW[0])) + NEW_WARM
    res = run_stage(dates, F, Q, ml, d >= dates[min(start, len(dates) - 1)], start, set(HINTS))
    mark(res, 0)
    return {"label": "exploratory: tries picked after the dev run", "participant days": len(dates),
            "new participant days": int((d >= NEW[0]).sum()), "scored from": dates[min(start, len(dates) - 1)].isoformat(),
            **info, "ml rows on new days": int(np.isfinite(ml[d >= NEW[0]]).all(axis=1).sum()),
            "new": res, "new passes": [k for k, r in res.items() if r["passes"]]}


def main(argv: list[str]) -> None:
    if argv and argv[0] == "hints":
        argv = argv[1:]
        result = clean(hints(Lake.from_env()))
    else:
        result = clean(study(Lake.from_env()))
    with open(argv[0], "w") as f:
        json.dump(result, f, indent=1)
    short = {k: v for k, v in result.items() if k not in ("dev", "new", "noise floor")}
    print(json.dumps(short, indent=1))
    for stage in ("dev", "new"):
        for k, r in (result.get(stage) or {}).items():
            v = r.get("vs plain") or r.get("vs past share") or {}
            print(stage, "|", k, "| days", r.get("days"), r.get("from"), r.get("to"), "| gain", v.get("gain"),
                  "halves", v.get("first half"), v.get("second half"), "| vs today", (r.get("vs today rule") or {}).get("gain"),
                  "| yes", r.get("yes share"), "| right", r.get("right"), "| brier", r.get("brier"), r.get("brier past share"),
                  "| error share", r.get("error share of plain"), "| chance", r.get("chance"),
                  "| after correction", r.get("chance after correction"), "| passes", r.get("passes"), "|", r.get("note"))
            if "trade" in r:
                print("   trade", r["trade"], "\n   always buy", r["always buy"])
    for k, v in (result.get("noise floor") or {}).items():
        print("floor |", k, "|", v)


if __name__ == "__main__":
    main(sys.argv[1:])
