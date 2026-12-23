"""Honesty pack: four checks that ask whether a backtest result is real or an artifact of how it was measured.

Ideas taken from Sahil Talwar's nifty-options-research write up, rebuilt here on this engine's simulator.

1. Fill convention stress. The same version again with every stop that was touched inside a bar filled at the
   open of the next bar instead of at the stop price. A large change means the edge lives in the fill assumption.
2. Era split with a negative control. In sample days are cut at confirm_start into a development era and a
   confirmation era. Each era gets the seven metrics and a t stat of trade P&L. A random rule with the same number
   of trades, the same sides and the same holding times in each era is run many times through the same split.
   A real effect beats the random rule in the confirmation era, not only in development.
3. Month by month stability. P&L and win rate per calendar month, the share of positive months and the longest
   run of losing months. Catches "rich on average, uneven month to month".
4. Definition audit for Indian expiries, for NIFTY and SENSEX series (engine.expiry). Lists the expiry eras the
   data covers and warns when the expiry weekday changes inside the span, so "expiry day" cannot quietly mean
   Thursday in one year and Tuesday in another.

Only sessions up to is_end are read. The held back days after it are never opened here, so running the pack
does not contaminate them. Nothing here ranks versions or sets the user's gates: the confirmation test reports
a one sided p value against the random rule, and alpha is the caller's.
"""
from __future__ import annotations

import math
from collections import OrderedDict
from dataclasses import replace
from datetime import date, datetime

import numpy as np

from .backtest import BacktestError, Bars, Execution, expand_grid, head_bars, simulate
from .expiry import index_of, span_audit
from .research import _metrics, _seven
from .trades import Trade

MIN_RUNS, MAX_RUNS = 20, 2000
MAX_RANDOM_WORK = 20_000_000      # runs x trades


def _t(x: np.ndarray) -> float | None:
    """t stat of the mean: mean / (sd / sqrt(n)). None below 2 values or with no spread."""
    if len(x) < 2:
        return None
    sd = float(x.std(ddof=1))
    if not sd > 0:
        return None
    return float(x.mean() / (sd / math.sqrt(len(x))))


def _round(v, nd=4):
    return None if v is None or (isinstance(v, float) and not math.isfinite(v)) else round(float(v), nd)


def _cut(b: Bars, is_end: date) -> Bars:
    sessions = sum(d <= is_end for d in b.session_date)
    if sessions < 2:
        raise BacktestError("Fewer than 2 sessions up to is_end.")
    return b if sessions == len(b.session_date) else head_bars(b, sessions)


def _run(template: str, p: dict, b: Bars, ex: Execution, stop_fill: str = "trigger"):
    first, last = b.session_bounds()
    out, _, _ = simulate(template, p, b, ex, first, last, {}, stop_fill=stop_fill)
    return out


def _bar_index(b: Bars, iso: str) -> int:
    us = int(datetime.fromisoformat(iso).timestamp() * 1e6)
    return int(np.searchsorted(b.ts, us))


# ------------------------------------------------------------------ 1. fill convention
def fill_stress(template: str, p: dict, b: Bars, ex: Execution) -> dict:
    normal = _run(template, p, b, ex)
    late = _run(template, p, b, ex, "next_open")
    window = (b.session_date[0], b.session_date[-1])
    m0 = _seven(_metrics([t for t, _ in normal], ex, window))
    m1 = _seven(_metrics([t for t, _ in late], ex, window))
    touched = sum(1 for _, d in normal if d["reason"] == "stop")
    r0, r1 = m0["return_pct"], m1["return_pct"]
    kept = r1 / r0 if r0 is not None and r1 is not None and r0 > 0 else None
    pf0, pf1 = m0["profit_factor"], m1["profit_factor"]
    return {
        "trigger_fill": m0,
        "next_open_fill": m1,
        "stop_exits": touched,
        "return_change_pct": _round(r1 - r0 if r0 is not None and r1 is not None else None),
        "profit_factor_change": _round(pf1 - pf0 if pf0 is not None and pf1 is not None else None),
        "return_kept": _round(kept),
        "note": ("No stop exits, so the fill rule changes nothing." if touched == 0 else
                 "Stops touched inside a bar are filled at the next bar's open in place of the stop price. "
                 "return_kept is the share of the normal return left after that change (only when the normal return is above 0)."),
    }


# ------------------------------------------------------------------ 2. era split with a random rule
def _eligible(b: Bars, sessions: np.ndarray, h: int, intraday: bool, era_of_session: np.ndarray) -> np.ndarray:
    """Entry bars j in the given sessions for which bar j + h exists, in the same session when intraday and in the
    same era otherwise, so a random holding never crosses into the other era."""
    j = np.flatnonzero(np.isin(b.session, sessions))
    j = j[j + h < b.n]
    if intraday:
        return j[b.session[j + h] == b.session[j]]
    return j[era_of_session[b.session[j + h]] == era_of_session[b.session[j]]]


def era_split(template: str, p: dict, b: Bars, ex: Execution, confirm_start: date, *, runs: int = 200,
              seed: int = 0, alpha: float = 0.05) -> dict:
    if not b.session_date[0] < confirm_start <= b.session_date[-1]:
        raise BacktestError(f"confirm_start must fall inside the in sample days, after {b.session_date[0]} and up to {b.session_date[-1]}.")
    if not MIN_RUNS <= runs <= MAX_RUNS:
        raise BacktestError(f"runs must be from {MIN_RUNS} to {MAX_RUNS}.")
    tr = _run(template, p, b, ex)
    era_of_session = np.array([0 if d < confirm_start else 1 for d in b.session_date])
    dev_days = [d for d in b.session_date if d < confirm_start]
    conf_days = [d for d in b.session_date if d >= confirm_start]
    eras = (("development", dev_days[0], dev_days[-1]), ("confirmation", conf_days[0], conf_days[-1]))
    cut = int(np.argmax(b.session >= len(dev_days)))        # first bar of the confirmation era
    mult = ex.point_value * ex.contracts
    slip = ex.slippage_points

    # Each real trade, or each part of one held across the cut, as
    # (era, side, bars held, exit at, exit slippage, pays entry costs, pays exit costs, trade).
    # A position held across the cut is marked at the last development close, as simulate_split does at is_end:
    # development counts the move up to there and pays the entry costs and commission, confirmation the move after
    # it and the exit costs. Its random counterparts carry the same split of costs.
    info = []
    for t, d in tr:
        j, k = _bar_index(b, d["entry_ts"]), _bar_index(b, d["exit_ts"])
        side = 1 if d["side"] == "long" else -1
        exit_slip = 0.0 if d["reason"] == "target" else slip
        # Signal and time exits fill at an open, session and data end exits at a close; a stop or target fills at
        # the open only when the bar opened through it.
        at_open = d["reason"] in ("signal", "time") or (
            d["reason"] in ("stop", "target") and math.isclose(d["exit"], b.o[k] - side * exit_slip, rel_tol=1e-9, abs_tol=1e-6))
        kind = "open" if at_open else "close"
        if j < cut <= k:
            mark = b.c[cut - 1]
            dev_pnl = (mark - d["entry"]) * side * mult - ex.cost_per_contract * ex.contracts
            dev_pnl -= abs(d["entry"]) * mult * ex.fee_pct / 100
            info.append((0, side, cut - 1 - j, "close", 0.0, True, False, replace(t, day=dev_days[-1], pnl=float(dev_pnl))))
            info.append((1, side, k - cut, kind, exit_slip, False, True, replace(t, pnl=float(t.pnl - dev_pnl))))
        else:
            info.append((int(era_of_session[b.session[j]]), side, max(k - j, 0), kind, exit_slip, True, True, t))
    work = runs * max(len(info), 1)
    if work > MAX_RANDOM_WORK:
        raise BacktestError(f"{runs} random runs x {len(info)} trades is too much for one call. Lower runs.")

    rng = np.random.default_rng(seed)
    out = []
    for e, (name, a, z) in enumerate(eras):
        mine = [x for x in info if x[0] == e]
        pnl = np.array([x[7].pnl for x in mine], dtype=float)
        window = (a, z)
        row = {"era": name, "first": a.isoformat(), "last": z.isoformat(),
               "sessions": int((era_of_session == e).sum()),
               "metrics": _seven(_metrics([x[7] for x in mine], ex, window)), "t_stat": _round(_t(pnl), 3)}
        # Random rule: same count, sides, bars held, exit fill (a bar's open or its close) and costs as the real
        # trades, entry bars drawn at random from the era, the whole holding inside the era. A part carried in from
        # development starts at the close before its first bar, with no entry costs, as the real part does.
        sess = np.flatnonzero(era_of_session == e)
        rand_pnl = np.zeros((runs, len(mine)))
        ok = True
        for spec in sorted({x[2:7] for x in mine}):
            h, kind, xs, pays_in, pays_out = spec
            cols = [i for i, x in enumerate(mine) if x[2:7] == spec]
            pool = _eligible(b, sess, h, bool(p.get("intraday")), era_of_session)
            if not pays_in:
                pool = pool[(pool > 0) & np.isin(b.session[np.maximum(pool - 1, 0)], sess)]
            if not len(pool):
                ok = False
                break
            j = rng.choice(pool, size=(runs, len(cols)))
            side = np.array([mine[i][1] for i in cols])
            px_in = b.o[j] + side * slip if pays_in else b.c[j - 1]
            px_out = (b.o if kind == "open" else b.c)[j + h] - side * xs
            v = (px_out - px_in) * side * mult
            if pays_in:
                v -= ex.cost_per_contract * ex.contracts + np.abs(px_in) * mult * ex.fee_pct / 100
            if pays_out:
                v -= np.abs(px_out) * mult * ex.fee_pct / 100
            rand_pnl[:, cols] = v
        if ok and len(mine) >= 2:
            m, sd = rand_pnl.mean(axis=1), rand_pnl.std(axis=1, ddof=1)
            # A run whose trades all made the same amount has no spread: its t is taken as +inf above zero, -inf below
            # and 0 at zero, so it still counts in the tail instead of being dropped.
            with np.errstate(divide="ignore", invalid="ignore"):
                rt = np.where(sd > 0, m / (sd / math.sqrt(len(mine))), np.sign(m) * np.inf)
            rt = np.nan_to_num(rt, nan=0.0, posinf=np.inf, neginf=-np.inf)
            real = row["t_stat"]
            row["random"] = {
                "runs": int(len(rt)),
                "no_spread_runs": int((sd <= 0).sum()),
                "t_median": _round(float(np.quantile(rt, 0.5, method="higher")), 3) if len(rt) else None,
                "t_95th": _round(float(np.quantile(rt, 0.95, method="higher")), 3) if len(rt) else None,
                "t_min": _round(float(rt.min()), 3) if len(rt) else None,
                "t_max": _round(float(rt.max()), 3) if len(rt) else None,
                # one sided: how often the random rule does at least as well as the real one
                "p_value": _round((1 + int((rt >= real).sum())) / (1 + len(rt)), 4) if real is not None and len(rt) else None,
            }
        else:
            row["random"] = None
        out.append(row)

    dev, conf = out
    p_conf = conf["random"]["p_value"] if conf["random"] else None
    if dev["t_stat"] is None or conf["t_stat"] is None or p_conf is None:
        verdict, why = "not_measured", "An era has fewer than 2 trades or no spread in P&L."
    elif dev["t_stat"] > 0 and conf["t_stat"] > 0 and p_conf < alpha:
        verdict, why = "pass", f"Positive in both eras and the random rule did as well in the confirmation era in only p = {p_conf} of runs."
    elif dev["t_stat"] > 0 and conf["t_stat"] <= 0:
        verdict, why = "fail", "Positive in development, gone in confirmation: the effect did not hold."
    else:
        verdict, why = "fail", f"The confirmation era does not beat the random rule at alpha {alpha} (p = {p_conf})."
    return {"confirm_start": confirm_start.isoformat(), "runs": runs, "seed": seed, "alpha": alpha, "eras": out,
            "status": verdict, "reason": why,
            "random_rule": "Same trade count, sides, bars held and exit fill per era: entry at a random bar's open, exit at "
                           "the open or the close of the bar the real trade left on, as the real one filled; same costs "
                           "and slippage. A position held across confirm_start is split there for both."}


# ------------------------------------------------------------------ 3. month by month
def _months(a: date, z: date):
    y, m = a.year, a.month
    while (y, m) <= (z.year, z.month):
        yield y, m
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def month_stability(trades: list[Trade], first: date, last: date) -> dict:
    by = OrderedDict(((y, m), []) for y, m in _months(first, last))
    for t in trades:
        by.setdefault((t.day.year, t.day.month), []).append(t.pnl)
    rows, run, worst_run = [], 0, 0
    for (y, m), xs in by.items():
        pnl = float(sum(xs))
        rows.append({"month": f"{y:04d}-{m:02d}", "trades": len(xs), "pnl": round(pnl, 2),
                     "win_rate": round(100 * sum(x > 0 for x in xs) / len(xs), 2) if xs else None})
        run = run + 1 if xs and pnl < 0 else 0
        worst_run = max(worst_run, run)
    traded = [r for r in rows if r["trades"]]
    pos = sum(r["pnl"] > 0 for r in traded)
    return {
        "months": rows,
        "months_traded": len(traded),
        "positive_months_pct": round(100 * pos / len(traded), 2) if traded else None,
        "longest_losing_run_months": worst_run,
        "note": "Months without trades show 0 trades and break a losing run.",
    }


# ------------------------------------------------------------------ the pack
def honesty_pack(template: str, params: dict, b: Bars, ex: Execution, is_end: date, confirm_start: date, *,
                 symbol: str = "", runs: int = 200, seed: int = 0, alpha: float = 0.05) -> dict:
    combos = expand_grid(template, params)
    if len(combos) != 1:
        raise BacktestError("The honesty pack takes one version: give one value per parameter.")
    p = combos[0]
    dev = _cut(b, is_end)
    tr = [t for t, _ in _run(template, p, dev, ex)]
    idx = index_of(symbol)
    return {
        "template": template,
        "params": p,
        "in_sample": {"first": dev.session_date[0].isoformat(), "last": dev.session_date[-1].isoformat(),
                      "sessions": len(dev.session_date), "is_end": is_end.isoformat()},
        "held_back_read": False,
        "metrics": _seven(_metrics(tr, ex, (dev.session_date[0], dev.session_date[-1]))),
        "fill_stress": fill_stress(template, p, dev, ex),
        "era_split": era_split(template, p, dev, ex, confirm_start, runs=runs, seed=seed, alpha=alpha),
        "month_stability": month_stability(tr, dev.session_date[0], dev.session_date[-1]),
        "expiry_audit": span_audit(idx, dev.session_date[0], dev.session_date[-1]) if idx else None,
        "execution": ex.to_dict(),
    }
