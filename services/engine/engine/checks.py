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
from dataclasses import dataclass, replace
from datetime import date, datetime, timedelta, timezone

import numpy as np

from .backtest import MAX_COMBOS, MAX_WORK, MIN_TRIAL_SD, BacktestError, Bars, Execution, expand_grid, simulate, head_bars as _head
from .market import market_fit, session_closes
from .metrics import expected_max_sharpe, probabilistic_sharpe
from .research import MIN_SESSIONS, _metrics, _regime_rows, _seven, _walk_forward, code_trades, daily_matrix, session_regimes
from .trades import Trade
from .validation import null_best_sharpes, pbo_cscv

STEPS = ("backtest", "lookahead", "overfitting", "walk_forward", "stress", "held_back")


MAX_CURVE = 20_000    # trades listed for the charts
BEST_DAYS = 10        # days taken away to see whether the result rests on a few of them
SHUFFLES = 2000       # times the trading days are dealt again at random
DAY_US = 86_400_000_000
IST = timezone(timedelta(hours=5, minutes=30))
MAX_SEARCH = 20_000   # largest grid of one idea in a bulk search, engine.bulk.MAX_COMBOS_PER_IDEA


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


def _lookahead(template: str, params: dict, b: Bars, ex: Execution, full, limit_to=None) -> tuple[list[dict], str | None]:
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
        c = Counter((i["exit_ts"], round(t.pnl, 6)) for t, i in _limited(limit_to, _trades(template, params, head, ex)) if i["exit_ts"] < limit)
        changed += sum((a - c).values()) + sum((c - a).values())
        compared += sum(a.values())
    if not compared:
        return [_check("changed_trades", None, "<=", 0)], "No trade closed before either cut, so nothing could be compared."
    return [_check("changed_trades", changed, "<=", 0)], f"{compared} trades compared across two cuts."


def _limited(limit_to, trades):
    return trades if limit_to is None else limit_to(trades)


def _last_ts(b: Bars) -> str:
    return datetime.fromtimestamp(b.ts[-1] / 1e6, tz=timezone.utc).isoformat()


def _split(b: Bars, is_end: date) -> tuple[list[date], list[date]]:
    is_s = [d for d in b.session_date if d <= is_end]
    held = [d for d in b.session_date if d > is_end]
    if len(is_s) < MIN_SESSIONS or len(held) < MIN_SESSIONS:
        raise BacktestError(f"is_end must leave at least {MIN_SESSIONS} sessions on each side of it.")
    return is_s, held


def _without_best_days(trades: list[Trade]) -> dict | None:
    """Net profit with the BEST_DAYS most profitable days taken away. None when there are not more days than that."""
    days: dict[date, float] = {}
    for t in trades:
        days[t.day] = days.get(t.day, 0.0) + t.pnl
    if len(days) <= BEST_DAYS:
        return None
    total = sum(days.values())
    return {"days_removed": BEST_DAYS, "trading_days": len(days), "net_pnl": total,
            "net_pnl_without": total - sum(sorted(days.values(), reverse=True)[:BEST_DAYS])}


def _by_hour(trades: list[Trade], entries: list[str]) -> list[dict]:
    """Trades and net profit by the India clock hour in which the trade was entered. entries go with trades, one each."""
    hours: dict[int, list[float]] = {}
    for t, at in zip(trades, entries):
        try:
            x = datetime.fromisoformat(at.strip().replace("Z", "+00:00"))
        except ValueError:
            return []                     # an unreadable time would put money in the wrong hour, so show none
        x = x if x.tzinfo else x.replace(tzinfo=timezone.utc)
        hours.setdefault(x.astimezone(IST).hour, []).append(t.pnl)
    return [{"hour": h, "total_trades": len(v), "net_pnl": float(sum(v))} for h, v in sorted(hours.items())]


def _shuffled_dates(trades: list[dict], b: Bars, runs: int = SHUFFLES, seed: int = 0) -> dict | None:
    """Did the days it chose matter? Each day's trades are moved together to another day picked at random, keeping their
    clock times, direction and length. The real and the moved trades are both measured from the entry bar's open to the
    exit bar's close, so stops and targets play no part and the charges, the same on both sides, are left out.
    trades: the info rows of simulate. None when there is nothing to shuffle."""
    if not trades:
        return None
    first, _ = b.session_bounds()
    stamp = lambda key: np.array([int(datetime.fromisoformat(t[key]).timestamp() * 1_000_000) for t in trades])
    j = np.searchsorted(b.ts, stamp("entry_ts"))
    k = np.searchsorted(b.ts, stamp("exit_ts"))
    side = np.array([1.0 if t["side"] == "long" else -1.0 for t in trades])
    held, same_day = k - j, b.session[j] == b.session[k]
    clock, slot = np.unique(b.ts % DAY_US, return_inverse=True)
    at = np.full((len(first), len(clock)), -1)          # the bar of each session at each clock time
    at[b.session, slot] = np.arange(b.n)
    days, day = np.unique(b.session[j], return_inverse=True)

    def average(entry: np.ndarray) -> float:
        exit_ = entry + held
        ok = (entry >= 0) & (exit_ < b.n)
        ok[ok] &= ~same_day[ok] | (b.session[exit_[ok]] == b.session[entry[ok]])
        if not ok.any():
            return math.nan
        return float((side[ok] * (b.c[exit_[ok]] / b.o[entry[ok]] - 1)).mean())

    real, rng = average(j), np.random.default_rng(seed)
    moved = np.array([average(at[rng.permutation(len(first))[:len(days)][day], slot[j]]) for _ in range(runs)])
    moved = moved[np.isfinite(moved)]
    if not len(moved):
        return None
    return {"runs": len(moved), "trades_average_pct": real * 100, "shuffled_average_pct": float(moved.mean()) * 100,
            "shuffles_as_good_pct": float((np.sum(moved >= real - 1e-12) + 1) / (len(moved) + 1) * 100)}


def _after(before, full, cut: date) -> tuple[list[Trade], bool]:
    """The trades of `full` that closed after `cut`, and whether one was carried over it. Both are lists of (trade, info),
    `before` from the same rule on the bars up to the cut. A position open at the cut was closed at that price there.
    Only the rest of its result comes after the cut, or the earlier part would count twice."""
    counted = {d["entry_ts"]: t.pnl for t, d in before if d["reason"] == "data_end"}
    out = [(replace(t, pnl=t.pnl - counted.get(d["entry_ts"], 0.0)), d["entry_ts"] in counted) for t, d in full if t.day > cut]
    return [t for t, _ in out], any(c for _, c in out)


def _code_after(before: list[Trade], entries: list[str], full: list[Trade], full_entries: list[str], cut: date) -> tuple[list[Trade], bool]:
    """The same for the trade lists of AI written code, which do not say why a trade closed. A trade that is only in the
    shorter run was closed because its bars ended there. The same position goes on in the full run, found by its entry time."""
    key = lambda t, at: (at[t.idx], t.ts, round(t.pnl, 6))
    same = Counter(key(t, full_entries) for t in full if t.day <= cut)
    counted: dict[str, list[float]] = {}
    for t in before:
        k = key(t, entries)
        if same[k] > 0:
            same[k] -= 1
        else:
            counted.setdefault(k[0], []).append(t.pnl)
    out, carried = [], False
    for t in full:
        if t.day <= cut:
            continue
        earlier = counted.get(full_entries[t.idx])
        if earlier:
            t, carried = replace(t, pnl=t.pnl - earlier.pop(0)), True
        out.append(t)
    return out, carried


CARRIED = "A position open at the cutoff counts here only from its cutoff price."
LUCK_LIMIT = 5.0      # the user's pass mark of 24 Dec 2026: luck alone does this well at most 5% of the time


def _exam_bars(b: Bars, first: date, last: date) -> tuple[Bars, int]:
    """The bars up to `last` and how many sessions come before `first`. Nothing after `last` is read."""
    b = _head(b, sum(d <= last for d in b.session_date))
    before = sum(d < first for d in b.session_date)
    if len(b.session_date) - before < MIN_SESSIONS:
        raise BacktestError(f"There are fewer than {MIN_SESSIONS} trading days from {first} to {last}.")
    return b, before


def _exam_trades(after: list[Trade], full: list[Trade], entry: list[str]) -> list[dict]:
    """The trades made on the exam days, one row each, for the prop firm simulator. `entry` is one time per trade of `full`.
    A position carried over the start keeps only what it made on the exam days, its open profit and loss measured from there."""
    rows = []
    for t in after:
        earlier = full[t.idx].pnl - t.pnl
        low = None if t.mae is None else min(t.mae - earlier, t.pnl, 0.0)
        high = None if t.mfe is None else max(t.mfe - earlier, t.pnl, 0.0)
        rows.append({"session": t.day.isoformat(), "entry": entry[t.idx], "exit": t.ts, "pnl": t.pnl, "mae": low, "mfe": high,
                     "carried": earlier != 0})
    return rows


def _exam(trades: list[Trade], carried: bool, b: Bars, before: int, ex: Execution, rule: list[dict], rule_mode: str, n_boot: int, seed: int) -> dict:
    """Profit after costs, and how often luck alone does as well. Luck is judged on days, not trades: the daily results
    with their average taken out are dealt again in blocks of days, and their Sharpe is set against the real one."""
    days = b.session_date[before:]
    m = _seven(_metrics(trades, ex, (days[0], days[-1])))
    checks = _rule_checks(m, rule)
    passed = _rule_status(checks, rule_mode) == "pass"
    daily = daily_matrix([trades], days, ex.capital)
    sd = float(daily.std(ddof=1))
    luck = None
    if sd > 0:
        nulls = null_best_sharpes(daily, n_boot=n_boot, seed=seed)
        luck = float((np.sum(nulls >= daily.mean() / sd) + 1) / (n_boot + 1) * 100)
    checks.append(_check("luck", luck, "<=", LUCK_LIMIT))
    sessions, closes = session_closes(b)
    base = max(before - 1, 0)   # the day before the exam gives the close its first return starts from
    note = "The rule made no trade on these days, so there is nothing to pass." if not trades else CARRIED if carried else None
    return {
        "first": days[0].isoformat(), "last": days[-1].isoformat(), "sessions": len(days),
        "status": "pass" if passed and checks[-1]["status"] == "pass" else "fail", "checks": checks, "note": note, "metrics": m,
        "market": market_fit(trades, sessions[base:], closes[base:], ex.capital, ex.days_per_year),
    }


def run_exam(template: str, params: dict, b: Bars, ex: Execution, first: date, last: date, *,
             rule: list[dict], rule_mode: str = "all", n_boot: int = 5000, seed: int = 0) -> dict:
    """The final exam of one frozen version on the sessions from first to last. Earlier bars only warm the rule up."""
    combos = expand_grid(template, params, 1)
    b, before = _exam_bars(b, first, last)
    head = _trades(template, combos[0], _head(b, before), ex) if before else []
    full = _trades(template, combos[0], b, ex)
    after, carried = _after(head, full, first - timedelta(days=1))
    rows = _exam_trades(after, [t for t, _ in full], [d["entry_ts"] for _, d in full])
    return _exam(after, carried, b, before, ex, rule, rule_mode, n_boot, seed) | {"trades": rows}


def run_code_exam(before_csv: str, before_entries: list[str], full_csv: str, full_entries: list[str], b: Bars, ex: Execution, first: date, last: date, *,
                  rule: list[dict], rule_mode: str = "all", n_boot: int = 5000, seed: int = 0) -> dict:
    """The same for AI written code, from its trades on the bars before the exam and on the bars up to its last day."""
    b, before = _exam_bars(b, first, last)
    head = code_trades(before_csv, _head(b, before)) if before else []
    full = code_trades(full_csv, b)
    if len(head) != len(before_entries) or len(full) != len(full_entries):
        raise BacktestError("Give one entry time per trade.")
    after, carried = _code_after(head, before_entries, full, full_entries, first - timedelta(days=1))
    rows = _exam_trades(after, full, full_entries)
    return _exam(after, carried, b, before, ex, rule, rule_mode, n_boot, seed) | {"trades": rows}


def run_checks(template: str, params: dict, b: Bars, ex: Execution, is_end: date, combination: int = 1, *,
               rule: list[dict], stress_multiple: float = 2.0, trial_sharpe_sd_annual: float | None = None, hold: bool = False, limit_to=None, **kw) -> dict:
    """One version of a template grid through the tests. With hold the held back days stay closed whatever the result.
    limit_to: takes a list of (trade, info) and returns the ones the rule is allowed, such as on some days only.
    trial_sharpe_sd_annual: for a version picked from a bulk search, the spread of annual Sharpe over that search. Its
    grid may be too big to run again here. Then only the one version runs, the tries still count the whole grid, and the
    tests that need every version are reported as not measured."""
    if ex.intrabar not in ("stop_first", "target_first", "skip"):
        raise BacktestError("intrabar must be stop_first, target_first or skip")
    combos = expand_grid(template, params, MAX_COMBOS if trial_sharpe_sd_annual is None else MAX_SEARCH)
    if not 1 <= combination <= len(combos):
        raise BacktestError(f"combination must be 1 to {len(combos)}")
    number, searched = combination, len(combos)
    if trial_sharpe_sd_annual is not None and (len(combos) > MAX_COMBOS or len(combos) * b.n > MAX_WORK):
        combos, combination = [combos[combination - 1]], 1
    if len(combos) * b.n > MAX_WORK:
        raise BacktestError(f"{len(combos)} combinations x {b.n:,} bars is too much for one run. Narrow the dates or the grid.")
    is_s, held = _split(b, is_end)
    dev = _head(b, len(is_s))
    cache: dict = {}
    every = [_limited(limit_to, _trades(template, p, dev, ex, cache)) for p in combos]
    chosen, p = every[combination - 1], combos[combination - 1]

    def held_trades():
        return _after(chosen, _limited(limit_to, _trades(template, p, b, ex)), is_end)

    r = _gates(
        combos, [[t for t, _ in tr] for tr in every], b, dev, ex, is_s, held, combination, rule=rule, stress_multiple=stress_multiple,
        searched=searched, trial_sharpe_sd_annual=trial_sharpe_sd_annual, entries=[d["entry_ts"] for _, d in chosen],
        shuffled=lambda: _shuffled_dates([d for _, d in chosen], dev),
        lookahead=lambda: _lookahead(template, p, dev, ex, chosen, limit_to),
        stressed=lambda hard: [t for t, _ in _limited(limit_to, _trades(template, p, dev, hard))], held_trades=None if hold else held_trades, **kw)
    return r | {"combination": number, "combinations": searched}


def run_code_checks(params: dict, trades_csv: str, stressed_csv: str, changed: int | None, compared: int, b: Bars, ex: Execution,
                    is_end: date, *, entries: list[str], held_csv: str | None = None, held_entries: list[str] | None = None,
                    rule: list[dict], **kw) -> dict:
    """The same tests for AI written code. The sandbox ran it on the in sample bars only: as is, with costs multiplied,
    and cut short for the look ahead test. held_csv is its run on every bar, sent only once the held back days may open. The entries are the entry times, one per line of the matching list."""
    is_s, held = _split(b, is_end)
    dev = _head(b, len(is_s))
    trades = code_trades(trades_csv, dev)
    if len(entries) != len(trades):
        raise BacktestError("Give one entry time per trade.")

    def held_trades():
        full = code_trades(held_csv, b)
        if len(held_entries or []) != len(full):
            raise BacktestError("Give one entry time per trade.")
        return _code_after(trades, entries, full, held_entries, is_end)

    note = f"{compared} trade comparisons made." if compared else "No trade closed before a cut, so nothing could be compared."
    look = [_check("changed_trades", changed if compared or changed else None, "<=", 0)], note
    return _gates([params], [trades], b, dev, ex, is_s, held, 1, rule=rule, lookahead=lambda: look,
                  entries=[entries[t.idx] for t in trades],
                  stressed=lambda _hard: code_trades(stressed_csv, dev), held_trades=held_trades if held_csv is not None else None, **kw)


def _gates(combos: list[dict], per_combo: list[list[Trade]], b: Bars, dev: Bars, ex: Execution, is_s: list[date], held: list[date],
           combination: int, *, entries: list[str], shuffled=lambda: None, lookahead, stressed, held_trades, rule: list[dict], rule_mode: str = "all", limits: dict,
           prior_trials: int = 0, folds: int = 5, regime_lookback: int = 20, stress_multiple: float = 2.0, pbo_blocks: int = 16,
           n_boot: int = 2000, seed: int = 0, go_past: tuple[str, ...] = (), searched: int | None = None,
           trial_sharpe_sd_annual: float | None = None) -> dict:
    if not rule:
        raise BacktestError("Say what a backtest must show before the other tests run.")
    p = combos[combination - 1]
    window = (is_s[0], is_s[-1])
    trades = per_combo[combination - 1]
    m = _metrics(trades, ex, window)
    metrics = _seven(m)

    # Deflated Sharpe: every version in this grid, plus what was tried before on the same series, counts as a try.
    n_trials = (searched or len(combos)) + prior_trials
    # Picked from a grid that is too big to run again: what needs every version of it cannot be measured here.
    cut = searched is not None and searched > len(combos)
    all_m = [_metrics(t, ex, window) for t in per_combo]
    sharpes = np.array([x.sharpe for x in all_m if x is not None and math.isfinite(x.sharpe)])
    sd_annual = trial_sharpe_sd_annual if trial_sharpe_sd_annual is not None else float(sharpes.std(ddof=1)) if len(sharpes) >= 2 else 0.0
    sd_annual = max(MIN_TRIAL_SD, sd_annual)
    dsr = None
    if m is not None and math.isfinite(m.sharpe):
        sr_star = expected_max_sharpe(n_trials, sd_annual / math.sqrt(ex.days_per_year))
        v = probabilistic_sharpe(m.sharpe / math.sqrt(ex.days_per_year), sr_star, m.days, m.skew, m.kurtosis)
        dsr = None if math.isnan(v) else v

    matrix = daily_matrix(per_combo, is_s, ex.capital)
    pbo, pbo_note = None, None
    if cut:
        pbo_note = f"Not measured: this version was picked from {searched:,}, too many to run again here."
    elif len(combos) < 2:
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
        checks, note = lookahead()
        return checks, _step_status(checks), note

    def overfitting_step():
        checks = [_check("dsr", dsr, ">=", limits.get("dsr"))]
        if cut or len(combos) >= 2:
            checks.append(_check("pbo", pbo, "<=", limits.get("pbo")))
        share = None if m is None or math.isnan(m.top5_share) else m.top5_share
        checks.append(_check("top5", share, "<=", limits.get("top5")))
        if limits.get("null") is not None:
            pct = None
            col = matrix[:, combination - 1]
            sd = col.std(ddof=1)
            if not cut and len(is_s) >= 10 and sd > 0:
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
        sm = _seven(_metrics(stressed(hard), hard, window))
        checks = _rule_checks(sm, rule)
        note = f"Costs, fees and slippage multiplied by {stress_multiple:g}."
        return checks, _rule_status(checks, rule_mode), note

    def held_back_step():
        after, carried = held_trades()
        hm = _seven(_metrics(after, ex, (held[0], held[-1])))
        checks = _rule_checks(hm, rule)
        steps[-1]["metrics"] = hm
        days, closes = session_closes(b)
        base = len(is_s) - 1  # the last day built on gives the close the first held back return starts from
        steps[-1]["market"] = market_fit(after, days[base:], closes[base:], ex.capital, ex.days_per_year)
        note = CARRIED if carried else None
        return checks, _rule_status(checks, rule_mode), note

    held_back_due = False
    runners = (backtest_step, lookahead_step, overfitting_step, walk_forward_step, stress_step, held_back_step)
    for step, run in zip(steps, runners):
        if step["key"] == "held_back" and "held_back" not in go_past and any(s["status"] != "pass" for s in steps[:-1]):
            step["note"] = "Stays closed until every step before it is measured and passes."
            break
        if step["key"] == "held_back" and held_trades is None:
            held_back_due = True
            break
        step["checks"], step["status"], step["note"] = run()
        if step["status"] == "fail" and step["key"] not in go_past:
            break

    return {
        "combination": combination, "combinations": len(combos), "params": p,
        "in_sample": {"first": is_s[0].isoformat(), "last": is_s[-1].isoformat(), "sessions": len(is_s)},
        "held_back": {"first": held[0].isoformat(), "last": held[-1].isoformat(), "sessions": len(held)},
        "execution": ex.to_dict(),
        "report": {"metrics": metrics, "market": market_fit(trades, *session_closes(dev), ex.capital, ex.days_per_year), "dsr": dsr, "n_trials": n_trials, "prior_trials": prior_trials, "pbo": pbo,
                   "pbo_note": pbo_note, "regimes": regimes,
                   "without_best_days": _without_best_days(trades), "by_hour": _by_hour(trades, entries),
                   "shuffled_dates": shuffled()},
        "rule": rule, "rule_mode": rule_mode, "limits": limits, "stress_multiple": stress_multiple,
        "walk_forward": wf_folds,
        "steps": steps,
        "go_past": [k for k in STEPS if k in go_past],
        "opened_held_back": steps[-1]["status"] != "not_run", "held_back_due": held_back_due,
        "curve": [{"exit_ts": t.ts, "pnl": round(t.pnl, 2)} for t in trades[:MAX_CURVE]],
    }


@dataclass(frozen=True)
class Sessions:
    """What the split needs to know about each session, in order: no returns, so nothing here can leak a result."""
    day: list[date]
    bars: np.ndarray
    first_ts: np.ndarray
    open: np.ndarray
    low: np.ndarray

    @classmethod
    def of(cls, b: Bars) -> "Sessions":
        first, _ = b.session_bounds()
        return cls(list(b.session_date), np.diff(np.r_[first, b.n]), b.ts[first], b.o[first], np.minimum.reduceat(b.l, first))

    @classmethod
    def join(cls, parts: list["Sessions"]) -> "Sessions":
        if not parts:
            raise BacktestError("No bars for that market, symbol, timeframe and date range.")
        cat = lambda k: np.concatenate([getattr(p, k) for p in parts])
        return cls([d for p in parts for d in p.day], cat("bars"), cat("first_ts"), cat("open"), cat("low"))


def plan_window(s: Sessions, *, share: float, max_bars: int, hold_from: date | None = None) -> dict:
    """Which sessions an idea is built on and which are held back.

    With hold_from (the instrument's lock) the split is already fixed. Without it, the newest sessions that fit in
    max_bars are split so that `share` of them come first. Only bar counts and dates decide it, never a result.
    """
    counts, days = s.bars, s.day

    def fit(idx: list[int], room: float) -> int:
        """How many of these sessions, taken in order, fit in `room` bars."""
        return int(np.searchsorted(np.cumsum(counts[idx]), room, side="right")) if idx else 0

    if hold_from is None:
        kept = fit(list(range(len(days)))[::-1], max_bars)
        lo, hi = len(days) - kept, len(days)
        cut = lo + int(kept * share)
    else:
        cut = sum(d < hold_from for d in days)
        lo = cut - fit(list(range(cut))[::-1], max_bars * share)
        hi = cut + fit(list(range(cut, len(days))), max_bars * (1 - share))
    if cut - lo < MIN_SESSIONS or hi - cut < MIN_SESSIONS:
        where = f" before {hold_from} and from it on" if hold_from else ""
        raise BacktestError(f"Not enough data to keep at least {MIN_SESSIONS} sessions in sample and {MIN_SESSIONS} held back{where}.")
    iso = lambda i: datetime.fromtimestamp(s.first_ts[i] / 1e6, tz=timezone.utc).isoformat()
    return {
        "available": {"first": days[0].isoformat(), "last": days[-1].isoformat(), "sessions": len(days), "bars": int(counts.sum())},
        "start": iso(lo), "end": iso(hi) if hi < len(days) else None, "is_end": days[cut - 1].isoformat(),
        "hold_from": days[cut].isoformat(), "in_sample_end": iso(cut),
        "in_sample": {"first": days[lo].isoformat(), "last": days[cut - 1].isoformat(), "sessions": cut - lo},
        "held_back": {"first": days[cut].isoformat(), "last": days[hi - 1].isoformat(), "sessions": hi - cut},
        "bars": int(counts[lo:hi].sum()), "first_price": float(s.open[lo]), "lowest_price": float(s.low[lo:cut].min()),
    }
