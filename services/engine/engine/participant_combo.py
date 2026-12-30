"""Participant positions combined with option writers, the index's own path and its heaviest stocks: do any of
these, alone or together, call the next session of Nifty or Bank Nifty?

Written 26 December 2026. The owner's reasons: institutions sell options heavily and hedge, so the option chain may
show where they push; and an index can only move through its heavy stocks, so those stocks may show it first. Every
rule is fixed here before any day is scored.

An identity first: today's index move IS the weighted move of its stocks. So a heavy stock's move on day t can only
help through what it says about day t+1. Nothing of day t+1 is an input; every family uses day t's files and
earlier ones, all published after day t's close.

Families (each computed for the index asked about, from day t and earlier)
  P  participants: the 104 inputs of participant_ml.py (every long and short pair of FII, DII, Pro and Client).
  O  option writers, from NSE's F&O file, the nearest expiry after day t, F the near future's close, closes and
     open interest only (settle prices of options are not used; see writer_footprint.py): log put over call open
     interest within F +/- 5%; that day's put less call open interest added (change_in_oi) over the band's open
     interest; call wall and put wall distance (the strike with most open interest above, below F) over F; max pain
     distance over F; at the money straddle (call and put closes at the strike nearest F) over F; skew, put close at
     the strike nearest 0.98F less call close nearest 1.02F, over F; the 1 session change of the put call log ratio
     and of the straddle (same expiry).
  I  index path, the near future: returns over 1, 5 and 20 sessions; log of day t's range over its open; day t's gap
     (open over the previous close of the same contract); where the close sits in the day's range; distance to the
     20 session high and low; 20 session realised volatility; 1 session change of all futures open interest.
  S  heavy stocks, from NSE's daily equity file (series EQ), a fixed list chosen before the run from the largest
     index weights over 2019 to 2024 (HDFC Ltd left out: it merged into HDFC Bank in July 2023):
       NIFTY      RELIANCE HDFCBANK ICICIBANK INFY TCS ITC LT KOTAKBANK AXISBANK SBIN
       BANKNIFTY  HDFCBANK ICICIBANK SBIN KOTAKBANK AXISBANK INDUSINDBK
     each stock's day t return (close over NSE's previous close, which allows for corporate actions); the equal
     weight basket's return; breadth (share up); spread of returns; basket less index (near future) return over 1
     and 5 sessions; basket delivery share less its 20 session median; basket turnover log over its 20 session
     median.
Tries    every family alone and in every combination: 15. Models: participant_ml.py's four (logistic regression,
         random forest, boosted trees, nearest neighbours). Targets: participant_ml.py's two (close to close, open to
         close). Indices: NIFTY, BANKNIFTY. 15 x 4 x 2 x 2 = 240 tries.
Days     dev only, 26 Dec 2014 to 14 Nov 2024 (read before: reused). The equity file starts in Aug 2019, so every try
         uses only the rows where all four families have every input: the same rows for all 240. Options and stocks
         are read from 1 Jun 2019 only. The first 500 rows
         only teach (fewer than participant_ml.py's 750, fixed here because the rows start in 2019); then a fit
         every 20 rows on every earlier row. 18 Nov 2024 to 9 Jul 2025 is never read. Newer days only for a pass.
Scores   participant_ml.py's: accuracy, precision, recall and F1 for up and down, ROC AUC and its halves, log loss,
         Brier, Z score against always up, the rivals always up and previous direction, and the trade check.
Luck     participant_ml.py's block shuffle of the AUC (2,000), Holm over the 240 tries plus 163 earlier ones on these
         files (participant studies 135, writer_footprint.py 28).
Pass     as participant_ml.py: AUC above 0.5 in both halves, accuracy above always up and above previous direction,
         corrected chance under 5%.
What adds value (information, not a pass mark): for each family, the mean AUC of the tries that hold it against
         the tries that do not, over the same models, targets and indices.

Repair   (26 Dec 2026, after run 51959305235 scored only about 300 days and the owner said "Repair and rerun")
         Two fixes, nothing else changes: (1) the option chain is kept for each day's two nearest expiries after it,
         so the 1 session changes of the put call ratio and straddle read the same expiry on the day before also
         when the weekly expiry switches; (2) a participant holding nothing in a pair (DII in index calls in 2023
         and 2024) has a net share of 0, not a missing one. The same 240 tries run again and count as new tries:
         Holm over the 240 plus 403 earlier (163 before, the first 240).
         Run: python -m engine.participant_combo repaired OUTPUT.json

Prints counts, rates and scores only. Run: python -m engine.participant_combo OUTPUT.json
"""
from __future__ import annotations

import io
import itertools
import json
import math
import sys
from datetime import date, timedelta

import numpy as np
import pyarrow.parquet as pq

from . import participant_ml as pm
from .forecasting.evaluation import clean
from .lake import Lake
from .participant_study import DEV, FAR, NEW, NEW_WARM, REFIT, WHO, _check_span, _key, load_futures

FAMILIES = ("P", "O", "I", "S")
COMBOS = ["+".join(c) for r in range(1, 5) for c in itertools.combinations(FAMILIES, r)]
STOCKS = {"NIFTY": ("RELIANCE", "HDFCBANK", "ICICIBANK", "INFY", "TCS", "ITC", "LT", "KOTAKBANK", "AXISBANK", "SBIN"),
          "BANKNIFTY": ("HDFCBANK", "ICICIBANK", "SBIN", "KOTAKBANK", "AXISBANK", "INDUSINDBK")}
TRAIN = 500
LATE = date(2019, 6, 1)          # options and stocks are read from here: the equity file starts in Aug 2019
EARLIER_TRIES = 163


def _parquet(lake: Lake, key: str, columns: list[str], filters: list) -> list[dict]:
    data = lake.store.get(key)
    if data is None:
        return []
    return pq.read_table(io.BytesIO(data), columns=columns, filters=filters).to_pylist()


# ------------------------------------------------------------------ O: option writers
def load_options(lake: Lake, symbol: str, spans, keep: int = 1) -> dict:
    """{day: {expiry: {(right, strike): (close, oi, change_in_oi)}}}, for each day only its nearest expiry after it
    (all that the family uses; `keep` 2 also keeps the next one, for the repair), read a year at a time."""
    import pyarrow as pa
    out: dict = {}
    cols = ["session_date", "expiry", "option_type", "strike", "close", "open_interest", "change_in_oi"]
    epoch = date(1970, 1, 1)
    for a, b in spans:
        _check_span(a, b)
        f = [("session_date", ">=", a), ("session_date", "<=", b), ("symbol", "=", symbol),
             ("option_type", "in", ["CE", "PE"])]
        for year in range(a.year, b.year + 1):
            data = lake.store.get(f"nse/fo_index/year={year}/data.parquet")
            if data is None:
                continue
            t = pq.read_table(io.BytesIO(data), columns=cols, filters=f)
            if t.num_rows == 0:
                continue
            num = lambda c: np.asarray(t[c].combine_chunks().cast(pa.int32()).to_numpy(zero_copy_only=False))
            day, exp = num("session_date"), num("expiry")
            right = np.asarray(t["option_type"].to_pylist())
            vals = {c: np.nan_to_num(np.asarray(t[c].to_numpy(zero_copy_only=False), dtype=float))
                    for c in ("strike", "close", "open_interest", "change_in_oi")}
            del t
            order = np.lexsort((exp, day))
            day, exp, right = day[order], exp[order], right[order]
            vals = {c: v[order] for c, v in vals.items()}
            cut = np.flatnonzero(np.diff(day)) + 1
            for s0, s1 in zip(np.r_[0, cut], np.r_[cut, len(day)]):
                d = int(day[s0])
                ahead = sorted({int(x) for x in exp[s0:s1] if x > d})[:keep]
                day_chains = {}
                for e in ahead:
                    rows = np.arange(s0, s1)[exp[s0:s1] == e]
                    day_chains[epoch + timedelta(days=e)] = {
                        (str(right[i]), float(vals["strike"][i])): (float(vals["close"][i]), float(vals["open_interest"][i]),
                                                                    float(vals["change_in_oi"][i]))
                        for i in rows if vals["strike"][i] > 0}
                if day_chains:
                    out[epoch + timedelta(days=d)] = day_chains
    return out


O_NAMES = ("log put call oi", "put less call oi added", "call wall distance", "put wall distance",
           "max pain distance", "straddle", "skew", "log put call oi change", "straddle change")


def _chain_numbers(chain: dict, F: float) -> dict:
    band = {k: v for k, v in chain.items() if abs(k[1] / F - 1) <= 0.05 + 1e-9}
    ce = sum(v[1] for (r, _), v in band.items() if r == "CE")
    pe = sum(v[1] for (r, _), v in band.items() if r == "PE")
    out = dict.fromkeys(O_NAMES[:7], math.nan)
    if ce > 0 and pe > 0:
        out["log put call oi"] = math.log(pe / ce)
        dce = sum(v[2] for (r, _), v in band.items() if r == "CE")
        dpe = sum(v[2] for (r, _), v in band.items() if r == "PE")
        out["put less call oi added"] = (dpe - dce) / (ce + pe)
    calls = [(v[1], k) for (r, k), v in chain.items() if r == "CE" and k >= F and v[1] > 0]
    puts = [(v[1], k) for (r, k), v in chain.items() if r == "PE" and k <= F and v[1] > 0]
    if calls:
        out["call wall distance"] = max(calls)[1] / F - 1
    if puts:
        out["put wall distance"] = max(puts)[1] / F - 1
    strikes = sorted({k for _, k in chain})
    if strikes:
        oi = {key: v[1] for key, v in chain.items()}
        pay = [sum(oi.get(("CE", k), 0) * max(s - k, 0) + oi.get(("PE", k), 0) * max(k - s, 0) for k in strikes)
               for s in strikes]
        out["max pain distance"] = strikes[int(np.argmin(pay))] / F - 1

    def close_at(right, target):
        got = [(abs(k - target), v[0]) for (r, k), v in chain.items() if r == right and v[0] > 0 and v[1] > 0]
        return min(got)[1] if got else math.nan

    both = sorted({k for (r, k) in chain if ("CE", k) in chain and ("PE", k) in chain
                   and chain[("CE", k)][0] > 0 and chain[("PE", k)][0] > 0}, key=lambda k: abs(k - F))
    if both:
        k = both[0]
        out["straddle"] = (chain[("CE", k)][0] + chain[("PE", k)][0]) / F
    out["skew"] = (close_at("PE", 0.98 * F) - close_at("CE", 1.02 * F)) / F
    return out


def option_family(dates: list, bars: dict, opts: dict, repaired: bool = False) -> np.ndarray:
    rows, prev = [], {}
    for i, d in enumerate(dates):
        k, ok = _key(bars, d)
        bar = bars.get(d, {}).get(k) if ok else None
        chains = opts.get(d, {})
        ahead = sorted(e for e in chains if e > d)
        v = dict.fromkeys(O_NAMES, math.nan)
        today = {}
        if bar and ahead:
            e = ahead[0]
            v |= _chain_numbers(chains[e], bar[3])
            today = {e: v}
            old = prev.get(e)
            if repaired and old is None and i > 0 and (d - dates[i - 1]).days <= FAR:
                pbar = bars.get(dates[i - 1], {}).get(k)
                pch = opts.get(dates[i - 1], {}).get(e)
                if pbar and pch:
                    old = _chain_numbers(pch, pbar[3])          # the same expiry, read on the day before
            if old and i > 0 and (d - dates[i - 1]).days <= FAR:
                v["log put call oi change"] = v["log put call oi"] - old["log put call oi"]
                v["straddle change"] = v["straddle"] - old["straddle"]
        prev = today
        rows.append([v[n] for n in O_NAMES])
    return np.array(rows, dtype=float)


# ------------------------------------------------------------------ I: index path
I_NAMES = ("return 1", "return 5", "return 20", "log range", "gap", "close in range", "from 20 high", "from 20 low",
           "volatility 20", "futures oi change")


def index_family(dates: list, lake_bars: dict, fut_oi: dict) -> np.ndarray:
    n = len(dates)
    close = np.full(n, np.nan)
    out = np.full((n, len(I_NAMES)), np.nan)
    ret = np.full(n, np.nan)
    for t, d in enumerate(dates):
        k, ok = _key(lake_bars, d)
        b = lake_bars.get(d, {}).get(k) if ok else None
        if not b:
            continue
        o, h, l, c = b
        prev = lake_bars.get(dates[t - 1], {}).get(k) if t > 0 and (d - dates[t - 1]).days <= FAR else None
        if prev:
            ret[t] = c / prev[3] - 1
            out[t, 4] = o / prev[3] - 1
        out[t, 3] = math.log((h - l) / o) if h > l else math.nan
        out[t, 5] = (c - l) / (h - l) if h > l else math.nan
        close[t] = c
        if t > 0 and d in fut_oi and dates[t - 1] in fut_oi and fut_oi[dates[t - 1]] > 0:
            out[t, 9] = fut_oi[d] / fut_oi[dates[t - 1]] - 1
    lr = np.log1p(ret)
    for t in range(n):
        for j, w in ((0, 1), (1, 5), (2, 20)):
            seg = lr[t - w + 1:t + 1] if t >= w - 1 else []
            if len(seg) == w and np.isfinite(seg).all():
                out[t, j] = float(np.expm1(seg.sum()))
        seg = lr[t - 19:t + 1] if t >= 19 else []
        if len(seg) == 20 and np.isfinite(seg).all():
            out[t, 8] = float(seg.std())
        win = close[t - 19:t + 1] if t >= 19 else []
        if len(win) == 20 and np.isfinite(win).all():
            out[t, 6], out[t, 7] = close[t] / win.max() - 1, close[t] / win.min() - 1
    return out


def futures_oi(lake: Lake, symbol: str, spans) -> dict:
    out: dict = {}
    cols = ["session_date", "instrument", "symbol", "open_interest"]
    for a, b in spans:
        _check_span(a, b)
        f = [("session_date", ">=", a), ("session_date", "<=", b), ("symbol", "=", symbol), ("instrument", "=", "future")]
        for year in range(a.year, b.year + 1):
            for r in _parquet(lake, f"nse/fo_index/year={year}/data.parquet", cols, f):
                out[r["session_date"]] = out.get(r["session_date"], 0.0) + (r["open_interest"] or 0.0)
    return out


# ------------------------------------------------------------------ S: heavy stocks
def load_equity(lake: Lake, symbols, spans) -> dict:
    """{day: {symbol: (prev_close, close, delivery_pct, turnover_lacs)}}"""
    out: dict = {}
    cols = ["session_date", "symbol", "series", "prev_close", "close", "delivery_pct", "turnover_lacs"]
    for a, b in spans:
        _check_span(a, b)
        f = [("session_date", ">=", a), ("session_date", "<=", b), ("symbol", "in", list(symbols)), ("series", "=", "EQ")]
        for year in range(a.year, b.year + 1):
            for r in _parquet(lake, f"nse/equity/year={year}/data.parquet", cols, f):
                out.setdefault(r["session_date"], {})[r["symbol"]] = (r["prev_close"], r["close"], r["delivery_pct"],
                                                                     r["turnover_lacs"])
    return out


def _trailing_median(x: np.ndarray, w: int = 20) -> np.ndarray:
    out = np.full(len(x), np.nan)
    for t in range(w, len(x)):
        past = x[t - w:t]
        past = past[np.isfinite(past)]
        if len(past) >= w * 3 // 4:
            out[t] = float(np.median(past))
    return out


def stock_family(dates: list, eq: dict, symbols, index_ret1: np.ndarray, index_ret5: np.ndarray) -> tuple[np.ndarray, list]:
    n = len(dates)
    R = np.full((n, len(symbols)), np.nan)
    dl = np.full((n, len(symbols)), np.nan)
    tv = np.full((n, len(symbols)), np.nan)
    for t, d in enumerate(dates):
        for j, s in enumerate(symbols):
            v = eq.get(d, {}).get(s)
            if v and v[0] and v[1] and v[0] > 0:
                R[t, j] = v[1] / v[0] - 1
                dl[t, j] = v[2] if v[2] is not None else np.nan
                tv[t, j] = v[3] if v[3] is not None and v[3] > 0 else np.nan
    with np.errstate(invalid="ignore"):
        basket = R.mean(axis=1)
        breadth = (R > 0).mean(axis=1)
        spread = R.std(axis=1)
        b5 = np.full(n, np.nan)
        lr = np.log1p(basket)
        for t in range(4, n):
            seg = lr[t - 4:t + 1]
            if np.isfinite(seg).all():
                b5[t] = float(np.expm1(seg.sum()))
        deliv = dl.mean(axis=1)
        turn = np.log(tv.sum(axis=1))
    whole = np.isfinite(R).all(axis=1)
    cols = [R[:, j] for j in range(len(symbols))] + [
        basket, breadth, spread, basket - index_ret1, b5 - index_ret5,
        deliv - _trailing_median(deliv), turn - _trailing_median(turn)]
    X = np.column_stack(cols)
    X[~whole] = np.nan
    names = [f"{s} return" for s in symbols] + ["basket return", "breadth", "spread", "basket less index",
                                                "basket less index 5", "delivery share surge", "turnover surge"]
    return X, names


# ------------------------------------------------------------------ the run
def build(lake: Lake, spans, repaired: bool = False):
    people, pairs = pm.load_people(lake, spans)
    dates = sorted(d for d, rows in people["oi"].items() if all(w in rows for w in WHO))
    P, pnames = pm.features(dates, people, pairs, empty_is_zero=repaired)
    fams, T, info = {}, {}, {"participant inputs": len(pnames)}
    late = [(max(a, LATE), b) for a, b in spans if b >= LATE]
    eq = load_equity(lake, set(STOCKS["NIFTY"]) | set(STOCKS["BANKNIFTY"]), late)
    info["equity days"] = len(eq)
    for name in ("NIFTY", "BANKNIFTY"):
        bars = load_futures(lake, name, spans)
        T[name] = pm.targets(dates, bars)
        I = index_family(dates, bars, futures_oi(lake, name, spans))
        O = option_family(dates, bars, load_options(lake, name, late, 2 if repaired else 1), repaired)
        S, snames = stock_family(dates, eq, STOCKS[name], I[:, 0], I[:, 1])
        fams[name] = {"P": P, "O": O, "I": I, "S": S}
        info[name] = {"inputs": {"P": P.shape[1], "O": O.shape[1], "I": I.shape[1], "S": S.shape[1]},
                      "rows with every family": int(np.isfinite(np.column_stack([P, O, I, S])).all(axis=1).sum())}
    return dates, fams, T, info


def run(dates, fams, T, scored, first=None, only=None) -> dict:
    res = {}
    for name, t in T.items():
        everything = np.column_stack([fams[name][f] for f in FAMILIES])
        common = np.isfinite(everything).all(axis=1)
        for target in pm.TARGETS:
            y = t[target]
            prev = t["previous"] if target == "close to close" else t["previous open to close"]
            idx = np.flatnonzero(common & np.isfinite(y))
            start = TRAIN if first is None else int(np.searchsorted(idx, first))
            for combo in COMBOS:
                X = np.column_stack([fams[name][f] for f in combo.split("+")])
                for model in pm.MODELS:
                    key = f"{name} | {target} | {combo} | {model}"
                    if only is not None and key not in only:
                        continue
                    if len(idx) <= start + REFIT:
                        res[key] = {"usable": int(len(idx)), "note": "too few rows", "beats": False, "chance": 1.0}
                        continue
                    p = pm.walk(X[idx], y[idx], model, start)
                    s = (np.arange(len(idx)) >= start) & scored[idx] & np.isfinite(p)
                    trade = target == "open to close"
                    res[key] = {"usable": int(len(idx))} | pm.score(
                        p[s], y[idx][s], prev[idx][s], t["move"][idx][s] if trade else None,
                        t["open"][idx][s] if trade else None, dates, idx[s])
    return res


def value(res: dict) -> dict:
    out = {}
    for f in FAMILIES:
        with_f = [r["AUC"] for k, r in res.items() if f in k.split(" | ")[2].split("+") and r.get("AUC") is not None]
        without = [r["AUC"] for k, r in res.items() if f not in k.split(" | ")[2].split("+") and r.get("AUC") is not None]
        out[f] = {"mean AUC with": float(np.mean(with_f)) if with_f else None,
                  "mean AUC without": float(np.mean(without)) if without else None}
    return out


def study(lake: Lake, repaired: bool = False) -> dict:
    earlier = EARLIER_TRIES + (240 if repaired else 0)
    dates, fams, T, info = build(lake, (DEV,), repaired)
    dev = run(dates, fams, T, np.ones(len(dates), bool))
    pm.mark(dev, earlier)
    out = {"repaired": repaired, "days": len(dates), **info, "tries": len(dev), "earlier tries counted": earlier,
           "dev passes": [k for k, r in dev.items() if r["passes"]], "what adds value": value(dev), "dev": dev}
    if out["dev passes"]:
        dates, fams, T, _ = build(lake, (DEV, NEW), repaired)
        d = np.array(dates)
        first = int(np.searchsorted(d, NEW[0])) + NEW_WARM
        new = run(dates, fams, T, d >= dates[min(first, len(dates) - 1)], first, set(out["dev passes"]))
        pm.mark(new, 0)
        out |= {"new": new, "new passes": [k for k, r in new.items() if r["passes"]]}
    return out


def coverage(lake: Lake) -> dict:
    """Counts only: for each family and input, the dev days from 2019 on where it is missing. Scores nothing."""
    dates, fams, T, info = build(lake, (DEV,))
    d = np.array(dates)
    late = d >= LATE
    out = {"days from Jun 2019": int(late.sum())}
    names = {"O": O_NAMES, "I": I_NAMES}
    for name, fam in fams.items():
        out[name] = {}
        for f, X in fam.items():
            miss = ~np.isfinite(X[late])
            cols = names.get(f, [str(j) for j in range(X.shape[1])])
            out[name][f] = {"rows missing any": int(miss.any(axis=1).sum()),
                            "by input": {c: int(m) for c, m in zip(cols, miss.sum(axis=0)) if m},
                            "by year": {str(y): int(miss.any(axis=1)[np.array([x.year for x in d[late]]) == y].sum())
                                        for y in range(2019, 2025)}}
    return out


def main(argv: list[str]) -> None:
    if argv and argv[0] == "coverage":
        print(json.dumps(clean(coverage(Lake.from_env())), indent=1))
        return
    repaired = bool(argv) and argv[0] == "repaired"
    argv = argv[1:] if repaired else argv
    result = clean(study(Lake.from_env(), repaired))
    with open(argv[0], "w") as f:
        json.dump(result, f, indent=1)
    print(json.dumps({k: v for k, v in result.items() if k not in ("dev", "new")}, indent=1))
    keep = ("days", "from", "to", "share up", "accuracy", "precision up", "recall up", "F1 up", "F1 down", "AUC",
            "AUC first half", "AUC second half", "Z score vs always up", "chance", "chance after correction", "passes",
            "accuracy, own days of previous direction")
    for stage in ("dev", "new"):
        for k, r in (result.get(stage) or {}).items():
            row = {x: r.get(x) for x in keep} | {"always up": (r.get("always up") or {}).get("accuracy"),
                                                  "previous": (r.get("previous direction") or {}).get("accuracy")}
            if "trade" in r:
                row["trade"] = r["trade"]
            print(stage, "|", k, "|", json.dumps(row, separators=(",", ":")))


if __name__ == "__main__":
    main(sys.argv[1:])
