"""One version of a strategy put through harder tests one at a time, stopping at the first that fails.

The order: backtest, look ahead, overfitting, walk forward, cost stress, held back days.
Steps 1 to 5 read only the sessions up to is_end. The held back days after it are opened only when every
earlier step was measured and passed, so a version that fails never uses them up.

The caller may choose to go past a failed step (go_past). The step stays failed; the later ones run anyway.
Naming held_back in go_past opens the held back days although an earlier step did not pass.

The report (the seven metrics, deflated Sharpe, probability of overfitting and regimes) is worked out for
every version, pass or fail. Only the steps stop early. The limits are the caller's: nothing here ranks
versions or picks one.
"""
from __future__ import annotations

import math
from collections import Counter
from dataclasses import replace
from datetime import date, datetime, timezone

import numpy as np

from .backtest import MAX_WORK, BacktestError, Bars, Execution, expand_grid, simulate
from .metrics import expected_max_sharpe, probabilistic_sharpe
from .research import MIN_SESSIONS, _metrics, _regime_rows, _seven, _walk_forward, daily_matrix, session_regimes
from .validation import null_best_sharpes, pbo_cscv

STEPS = ("backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back")


def _head(b: Bars, sessions: int) -> Bars:
    """The bars of the first `sessions` sessions."""
    n = int(np.searchsorted(b.session, sessions))
    return Bars(b.ts[:n], b.session[:n], b.session_date[:sessions], b.o[:n], b.h[:n], b.l[:n], b.c[:n])


def _trades(template: str, params: dict, b: Bars, ex: Execution, cache: dict | None = None):
    first, last = b.session_bounds()
    out, _, _ = simulate(template, params, b, ex, first, last, {} if cache is None else cache)
    return out


def _check(name: str, value, op: str, limit, *, infinite: bool = False) -> dict:
    """A missing limit is reported as such; a missing value is never a pass."""
    row = {"name": name, "value": value, "op": op, "limit": limit}
    if infinite:
        row |= {"value": None, "infinite": True}
    if limit is None:
        return row | {"status": "no_limit"}
    x = math.inf if infinite else value
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return row | {"status": "not_measured"}
    ok = x > limit if op == ">" else x >= limit if op == ">=" else x <= limit
    return row | {"status": "pass" if ok else "fail"}


def _step_status(checks: list[dict]) -> str:
    states = {c["status"] for c in checks}
    if "fail" in states:
        return "fail"
    return "not_measured" if "not_measured" in states else "pass"


def _rule_checks(metrics: dict, rule: list[dict]) -> list[dict]:
    return [_check(r["metric"], metrics[r["metric"]], r["op"], r["value"],
                   infinite=r["metric"] == "profit_factor" and bool(metrics.get("profit_factor_infinite")))
            for r in rule]


def _rule_status(checks: list[dict], mode: str) -> str:
    if mode == "any":
        return "pass" if any(c["status"] == "pass" for c in checks) else "fail"
    # A rule value that could not be computed (no trades, no losing day) does not pass a backtest.
    return "pass" if all(c["status"] == "pass" for c in checks) else "fail"


def _lookahead(template: str, params: dict, b: Bars, ex: Execution, full) -> tuple[list[dict], str | None]:
    """Run again with the later bars cut off. Code that reads only past bars makes the same trades before the cut."""
    n = len(b.session_date)
    if n < 6:
        return [_check("changed_trades", None, "<=", 0)], "The window has fewer than 6 sessions."
    changed, compared = 0, 0
    for keep in (n // 3, 2 * n // 3):
        head = _head(b, keep)
        # A trade still open at the cut, or closed only because the data ended, may honestly differ.
        limit = _last_ts(head)
        a = Counter((i["exit_ts"], round(t.pnl, 6)) for t, i in full if i["exit_ts"] < limit)
        c = Counter((i["exit_ts"], round(t.pnl, 6)) for t, i in _trades(template, params, head, ex) if i["exit_ts"] < limit)
        changed += sum((a - c).values()) + sum((c - a).values())
        compared += sum(a.values())
    if not compared:
        return [_check("changed_trades", None, "<=", 0)], "No trade closed before either cut, so nothing could be compared."
    return [_check("changed_trades", changed, "<=", 0)], f"{compared} trades compared across two cuts."


def _last_ts(b: Bars) -> str:
    return datetime.fromtimestamp(b.ts[-1] / 1e6, tz=timezone.utc).isoformat()


def run_checks(template: str, params: dict, b: Bars, ex: Execution, is_end: date, combination: int = 1, *,
               rule: list[dict], rule_mode: str = "all", limits: dict, prior_trials: int = 0, folds: int = 5,
               regime_lookback: int = 20, stress_multiple: float = 2.0, pbo_blocks: int = 16, n_boot: int = 2000,
               seed: int = 0, go_past: tuple[str, ...] = ()) -> dict:
    if ex.intrabar not in ("stop_first", "target_first", "skip"):
        raise BacktestError("intrabar must be stop_first, target_first or skip")
    combos = expand_grid(template, params)
    if not 1 <= combination <= len(combos):
        raise BacktestError(f"combination must be 1 to {len(combos)}")
    if len(combos) * b.n > MAX_WORK:
        raise BacktestError(f"{len(combos)} combinations x {b.n:,} bars is too much for one run. Narrow the dates or the grid.")
    if not rule:
        raise BacktestError("Say what a backtest must show before the other tests run.")
    is_s = [d for d in b.session_date if d <= is_end]
    held = [d for d in b.session_date if d > is_end]
    if len(is_s) < MIN_SESSIONS or len(held) < MIN_SESSIONS:
        raise BacktestError(f"is_end must leave at least {MIN_SESSIONS} sessions on each side of it.")
    dev = _head(b, len(is_s))
    window = (is_s[0], is_s[-1])

    cache: dict = {}
    every = [_trades(template, p, dev, ex, cache) for p in combos]
    per_combo = [[t for t, _ in tr] for tr in every]
    chosen, p = every[combination - 1], combos[combination - 1]
    trades = per_combo[combination - 1]
    m = _metrics(trades, ex, window)
    metrics = _seven(m)

    # Deflated Sharpe: every version in this grid, plus what was tried before on the same series, counts as a try.
    n_trials = len(combos) + prior_trials
    all_m = [_metrics(t, ex, window) for t in per_combo]
    sharpes = np.array([x.sharpe for x in all_m if x is not None and math.isfinite(x.sharpe)])
    sd_annual = float(sharpes.std(ddof=1)) if len(sharpes) >= 2 else 0.5
    dsr = None
    if m is not None and math.isfinite(m.sharpe):
        sr_star = expected_max_sharpe(n_trials, sd_annual / math.sqrt(ex.days_per_year))
        v = probabilistic_sharpe(m.sharpe / math.sqrt(ex.days_per_year), sr_star, m.days, m.skew, m.kurtosis)
        dsr = None if math.isnan(v) else v

    matrix = daily_matrix(per_combo, is_s, ex.capital)
    pbo, pbo_note = None, None
    if len(combos) < 2:
        pbo_note = "Does not apply: one version was run, so nothing was picked from a set."
    elif len(is_s) < 2 * pbo_blocks:
        pbo_note = f"Needs at least {2 * pbo_blocks} in sample sessions."
    else:
        pbo = pbo_cscv(matrix, pbo_blocks, 5000, seed).pbo

    regimes = None
    if len(dev.session_date) > regime_lookback + 1:
        labels = session_regimes(dev, regime_lookback)
        vols = np.array([x["vol"] for x in labels.values()])
        if len(vols) >= 3:
            cuts = (float(np.percentile(vols, 100 / 3)), float(np.percentile(vols, 200 / 3)))
            regimes = {"lookback_sessions": regime_lookback, "rows": _regime_rows(trades, labels, cuts)}

    steps = [{"key": k, "status": "not_run", "checks": [], "note": None} for k in STEPS]
    wf_folds = None

    def backtest_step():
        checks = _rule_checks(metrics, rule)
        return checks, _rule_status(checks, rule_mode), None

    def lookahead_step():
        checks, note = _lookahead(template, p, dev, ex, chosen)
        return checks, _step_status(checks), note

    def overfitting_step():
        checks = [_check("dsr", dsr, ">=", limits.get("dsr"))]
        if len(combos) >= 2:
            checks.append(_check("pbo", pbo, "<=", limits.get("pbo")))
        share = None if m is None or math.isnan(m.top5_share) else m.top5_share
        checks.append(_check("top5", share, "<=", limits.get("top5")))
        if limits.get("null") is not None:
            pct = None
            col = matrix[:, combination - 1]
            sd = col.std(ddof=1)
            if len(is_s) >= 10 and sd > 0:
                nulls = null_best_sharpes(matrix, n_boot=n_boot, seed=seed)
                pct = float((nulls < col.mean() / sd).mean() * 100)
            checks.append(_check("null", pct, ">=", limits.get("null")))
        return checks, _step_status(checks), pbo_note

    def walk_forward_step():
        nonlocal wf_folds
        if len(is_s) < folds + 1:
            checks = [_check("wfe", None, ">=", limits.get("wfe"))]
            return checks, _step_status(checks), f"Needs at least {folds + 1} in sample sessions."
        wf = _walk_forward(per_combo, combos, is_s, ex, {"folds": folds, "mode": "rolling", "select_by": "sharpe"})
        wf_folds = wf
        eff = wf["efficiency"]
        ratio = None if eff is None else eff["wfe"]
        checks = [_check("wfe", ratio, ">=", limits.get("wfe"))]
        note = f"{folds} rolling folds, picking by Sharpe."
        if len(combos) > 1:
            note += " This judges picking from the whole set, not this version alone."
        # A ratio the engine cannot form means training lost money or never traded: the test ran and did not pass.
        if ratio is None and limits.get("wfe") is not None:
            checks[0]["status"] = "fail"
            note += " No ratio: the training windows did not make money."
        return checks, _step_status(checks), note

    def stress_step():
        hard = replace(ex, cost_per_contract=ex.cost_per_contract * stress_multiple,
                       slippage_points=ex.slippage_points * stress_multiple, fee_pct=ex.fee_pct * stress_multiple)
        sm = _seven(_metrics([t for t, _ in _trades(template, p, dev, hard)], hard, window))
        checks = _rule_checks(sm, rule)
        note = f"Costs, fees and slippage multiplied by {stress_multiple:g}."
        return checks, _rule_status(checks, rule_mode), note

    def held_back_step():
        # A position open at the cutoff was already closed at that price for steps 1 to 5. Only the rest of its
        # result belongs to the held back days, or the earlier part would count twice.
        counted = {d["entry_ts"]: t.pnl for t, d in _trades(template, p, dev, ex) if d["reason"] == "data_end"}
        full = [(replace(t, pnl=t.pnl - counted.get(d["entry_ts"], 0.0)), d["entry_ts"] in counted)
                for t, d in _trades(template, p, b, ex) if t.day > is_end]
        hm = _seven(_metrics([t for t, _ in full], ex, (held[0], held[-1])))
        checks = _rule_checks(hm, rule)
        steps[-1]["metrics"] = hm
        note = "A position open at the cutoff counts here only from its cutoff price." if any(c for _, c in full) else None
        return checks, _rule_status(checks, rule_mode), note

    runners = (backtest_step, lookahead_step, overfitting_step, walk_forward_step, stress_step, held_back_step)
    for step, run in zip(steps, runners):
        if step["key"] == "held_back" and "held_back" not in go_past and any(s["status"] != "pass" for s in steps[:-1]):
            step["note"] = "Stays closed until every step before it is measured and passes."
            break
        step["checks"], step["status"], step["note"] = run()
        if step["status"] == "fail" and step["key"] not in go_past:
            break

    return {
        "combination": combination, "combinations": len(combos), "params": p,
        "in_sample": {"first": is_s[0].isoformat(), "last": is_s[-1].isoformat(), "sessions": len(is_s)},
        "held_back": {"first": held[0].isoformat(), "last": held[-1].isoformat(), "sessions": len(held)},
        "execution": ex.to_dict(),
        "report": {"metrics": metrics, "dsr": dsr, "n_trials": n_trials, "prior_trials": prior_trials, "pbo": pbo,
                   "pbo_note": pbo_note, "regimes": regimes},
        "rule": rule, "rule_mode": rule_mode, "limits": limits, "stress_multiple": stress_multiple,
        "walk_forward": wf_folds,
        "steps": steps,
        "go_past": [k for k in STEPS if k in go_past],
        "opened_held_back": steps[-1]["status"] != "not_run",
    }
