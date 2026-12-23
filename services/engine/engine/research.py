"""Research checks for one idea: in sample and out of sample, walk forward, overfitting, costs,
Monte Carlo, regimes, and a time of day return profile.

Every rule that changes a result is a required input, never a default chosen here:
the split date, the walk forward fold count, mode and selection metric, the cost levels,
the number of Monte Carlo runs and the regime lookback. Diagnostic settings that only shape a
statistic (PBO block count, Monte Carlo seed) have stated defaults and are echoed in the output.

Discovery, validation and locked out of sample are kept apart:

* The in sample (IS) window is every session up to and including `is_end`. Walk forward, PBO,
  the deflated Sharpe, cost stress, Monte Carlo and regimes all use IS trades only.
* The out of sample (OOS) window is every session after `is_end`. Its metrics are reported next to
  IS for every combination, but nothing here selects on them. Choosing a combination because of its
  OOS numbers contaminates the OOS window; the web app counts how often a window has been looked at.
"""
from __future__ import annotations

import math
from datetime import date, datetime, timezone

import numpy as np

from .backtest import MIN_TRIAL_SD, SEVEN, BacktestError, Bars, Execution, expand_grid, grid_deflated_sharpe, simulate, simulate_split, MAX_WORK
from .market import market_fit, session_closes
from .metrics import compute_metrics, expected_max_sharpe, probabilistic_sharpe
from .trades import Trade
from .validation import pbo_cscv, walk_forward_efficiency

SELECT_BY = ("sharpe", "profit_factor", "return_pct", "win_rate")
MAX_MC_WORK = 60_000_000          # combinations x runs x trades
MIN_SESSIONS = 2


def _seven(m) -> dict:
    if m is None:
        return {k: (0 if k == "total_trades" else None) for k in SEVEN} | {"net_pnl": 0.0}
    d = m.to_dict()
    return {k: d[k] for k in SEVEN} | {"profit_factor_infinite": d["profit_factor_infinite"], "net_pnl": d["net_pnl"]}


def _metric_value(m, key: str) -> float:
    """Value used to rank combinations inside a walk forward fold. Missing values rank last."""
    if m is None:
        return -math.inf
    v = getattr(m, key)
    return v if isinstance(v, (int, float)) and not math.isnan(v) else -math.inf


def _window(sessions: list[date]) -> tuple[date, date] | None:
    return (sessions[0], sessions[-1]) if sessions else None


def _metrics(trades: list[Trade], ex: Execution, window, n_trials: int = 1, trial_sd: float = 0.5):
    return compute_metrics(trades, ex.capital, ex.days_per_year, n_trials, trial_sd, window=window) if trades else None


def daily_matrix(per_combo: list[list[Trade]], sessions: list[date], capital: float) -> np.ndarray:
    """T x N matrix of daily P&L / capital on the exchange calendar of the bars (one row per session)."""
    pos = {d: i for i, d in enumerate(sessions)}
    m = np.zeros((len(sessions), len(per_combo)))
    for j, tr in enumerate(per_combo):
        for t in tr:
            i = pos.get(t.day)
            if i is not None:
                m[i, j] += t.pnl / capital
    return m


MC_CHUNK = 512


def monte_carlo(pnl: np.ndarray, capital: float, runs: int, rng: np.random.Generator) -> dict:
    """Two resamplings of one trade list.

    reshuffle: the same trades in random order. Net P&L is unchanged, so this shows how much of the
      max drawdown and the longest losing run came from the order the trades happened to arrive in.
    bootstrap: trades drawn with replacement, same count. Shows the spread of the net result.
    """
    n = len(pnl)
    if n < 2 or runs <= 0:
        return {}
    # MC_CHUNK runs at a time: the same draws in the same order as all at once, in less memory and time.
    sizes = [min(MC_CHUNK, runs - at) for at in range(0, runs, MC_CHUNK)]
    dd, streak = [], []
    for m in sizes:
        x = pnl[np.argsort(rng.random((m, n)), axis=1)]
        paths = np.cumsum(x, axis=1)
        paths += capital
        peaks = np.maximum.accumulate(paths, axis=1)
        np.maximum(peaks, capital, out=peaks)
        dd.append(((peaks - paths) / peaks).max(axis=1) * 100)
        losing = x < 0
        longest, cur = np.zeros(m, dtype=int), np.zeros(m, dtype=int)
        for k in range(n):
            cur = np.where(losing[:, k], cur + 1, 0)
            longest = np.maximum(longest, cur)
        streak.append(longest)
    dd, streak = np.concatenate(dd), np.concatenate(streak)
    boot = np.concatenate([pnl[rng.integers(0, n, size=(m, n))].sum(axis=1) for m in sizes]) / capital * 100
    eq = capital + np.cumsum(pnl)
    pk = np.maximum.accumulate(np.r_[capital, eq])[1:]
    actual_dd = float(((pk - eq) / pk).max() * 100)
    q = lambda x, p: float(np.percentile(x, p))
    return {
        "runs": runs,
        "actual_max_drawdown_pct": actual_dd,
        "reshuffled_max_drawdown_pct": {"p50": q(dd, 50), "p95": q(dd, 95), "p99": q(dd, 99)},
        "actual_drawdown_percentile": float((dd < actual_dd).mean() * 100),
        "reshuffled_longest_losing_run": {"p50": q(streak, 50), "p95": q(streak, 95)},
        "bootstrap_return_pct": {"p5": q(boot, 5), "p50": q(boot, 50), "p95": q(boot, 95)},
        "bootstrap_prob_loss": float((boot < 0).mean() * 100),
    }


def session_regimes(b: Bars, lookback: int) -> dict[date, dict]:
    """Label each session by conditions known before it opened, from closes of earlier sessions only.

    volatility: trailing `lookback` session standard deviation of session close to close log returns,
      cut into low, mid and high at the terciles of the in sample values (set by the caller).
    trend: sign of the trailing `lookback` session log return (up when above 0, else down).
    Sessions without a full lookback get no label.
    """
    _, last = b.session_bounds()
    closes = b.c[last]
    r = np.diff(np.log(closes))                       # r[k] = return of session k+1
    out: dict[date, dict] = {}
    for s in range(lookback + 1, len(closes)):
        w = r[s - 1 - lookback:s - 1]                 # returns of sessions s-lookback .. s-1
        out[b.session_date[s]] = {"vol": float(w.std(ddof=1)), "trend": "up" if w.sum() > 0 else "down"}
    return out


def _regime_rows(trades: list[Trade], labels: dict[date, dict], cuts: tuple[float, float]) -> dict:
    groups: dict[str, list[float]] = {}
    for t in trades:
        lab = labels.get(t.day)
        if lab is None:
            continue
        v = "low_vol" if lab["vol"] <= cuts[0] else ("high_vol" if lab["vol"] > cuts[1] else "mid_vol")
        for g in (v, f"trend_{lab['trend']}"):
            groups.setdefault(g, []).append(t.pnl)
    out = {}
    for g, p in groups.items():
        a = np.asarray(p)
        gw, gl = a[a > 0].sum(), a[a < 0].sum()
        out[g] = {
            "total_trades": int(len(a)),
            "win_rate": float((a > 0).mean() * 100),
            "profit_factor": float(gw / -gl) if gl < 0 else None,
            "profit_factor_infinite": bool(gl == 0 and gw > 0),
            "avg_trade": float(a.mean()),
            "net_pnl": float(a.sum()),
        }
    return out


def validate_grid(template: str, params: dict, b: Bars, ex: Execution, is_end: date, *,
                  walk_forward: dict | None = None, extra_costs: list[float] | None = None,
                  monte_carlo_runs: int = 0, regime_lookback: int | None = None,
                  pbo_blocks: int = 16, seed: int = 0, prior_trials: int = 0) -> dict:
    combos = expand_grid(template, params)
    n = len(combos)
    if n * b.n > MAX_WORK:
        raise BacktestError(f"{n} combinations x {b.n:,} bars is too much for one run. Narrow the dates or the grid.")
    sessions = list(b.session_date)
    is_s = [d for d in sessions if d <= is_end]
    oos_s = [d for d in sessions if d > is_end]
    if len(is_s) < MIN_SESSIONS:
        raise BacktestError(f"The in sample window has {len(is_s)} sessions; move is_end later.")
    if len(oos_s) < MIN_SESSIONS:
        raise BacktestError(f"The out of sample window has {len(oos_s)} sessions; move is_end earlier.")

    caches: tuple[dict, dict] = ({}, {})
    per_combo, ambiguous = [], []
    for p in combos:
        tr, amb = simulate_split(template, p, b, ex, is_end, caches)
        per_combo.append(tr)
        ambiguous.append(amb)
    return {"template": template, **evaluate_trade_lists(
        combos, per_combo, ambiguous, b, ex, is_end, walk_forward=walk_forward, extra_costs=extra_costs,
        monte_carlo_runs=monte_carlo_runs, regime_lookback=regime_lookback, pbo_blocks=pbo_blocks, seed=seed,
        prior_trials=prior_trials)}


def search_checks(is_tr: list[list[Trade]], combos: list[dict], is_s: list[date], ex: Execution,
                  walk_forward: dict | None = None, pbo_blocks: int = 16, seed: int = 0) -> dict:
    """PBO and walk forward over the in sample trades of every version that was searched."""
    # Probability of backtest overfitting on the IS daily returns of every combination.
    if len(combos) >= 2 and len(is_s) >= 2 * pbo_blocks:
        pbo = pbo_cscv(daily_matrix(is_tr, is_s, ex.capital), pbo_blocks, 5000, seed).to_dict()
        pbo.pop("logits", None)
    else:
        pbo = {"skipped": f"needs at least 2 combinations and {2 * pbo_blocks} in sample sessions"}
    return {"pbo": pbo} | ({"walk_forward": _walk_forward(is_tr, combos, is_s, ex, walk_forward)} if walk_forward else {})


def evaluate_trade_lists(combos: list[dict], per_combo: list[list[Trade]], ambiguous: list[int], b: Bars,
                         ex: Execution, is_end: date, *, walk_forward: dict | None = None,
                         extra_costs: list[float] | None = None, monte_carlo_runs: int = 0,
                         regime_lookback: int | None = None, pbo_blocks: int = 16, seed: int = 0,
                         prior_trials: int = 0, trial_sharpe_sd_annual: float | None = None,
                         held_back: bool = True, search_wide: bool = True) -> dict:
    """The IS and OOS checks for any set of trade lists on the same bars, one list per combination.
    held_back=False: the bars stop at is_end, so nothing out of sample is read or reported.
    prior_trials: variants of the same idea tested in earlier runs; they widen the deflated Sharpe's trial count.
    trial_sharpe_sd_annual: spread of annual Sharpe across every trial, when these lists are a selected subset
    (for example the survivors of kill gates). Without it the spread is taken from these lists themselves.
    search_wide=False leaves out PBO and walk forward: both judge how a version was picked, so they mean nothing on a
    subset already picked on this window. The caller then runs search_checks on every version it searched."""
    n = len(combos)
    sessions = list(b.session_date)
    is_s = [d for d in sessions if d <= is_end]
    oos_s = [d for d in sessions if d > is_end]
    if len(is_s) < MIN_SESSIONS:
        raise BacktestError(f"The in sample window has {len(is_s)} sessions; move is_end later.")
    if not held_back and oos_s:
        raise BacktestError("These bars reach past is_end, so the held back sessions would be read.")
    if held_back and len(oos_s) < MIN_SESSIONS:
        raise BacktestError(f"The out of sample window has {len(oos_s)} sessions; move is_end earlier.")
    is_tr = [[t for t in tr if t.day <= is_end] for tr in per_combo]
    oos_tr = [[t for t in tr if t.day > is_end] for tr in per_combo]
    is_w, oos_w = _window(is_s), _window(oos_s) if held_back else None
    is_m = [_metrics(t, ex, is_w) for t in is_tr]
    oos_m = [_metrics(t, ex, oos_w) for t in oos_tr] if held_back else []

    # Deflated Sharpe: the null's spread is the cross section of IS Sharpes of this very grid.
    sharpes = np.array([m.sharpe for m in is_m if m is not None and math.isfinite(m.sharpe)])
    n_trials = n + prior_trials
    sd_annual = trial_sharpe_sd_annual if trial_sharpe_sd_annual is not None else (
        float(sharpes.std(ddof=1)) if len(sharpes) >= 2 else 0.0 if prior_trials else None)
    if sd_annual is not None:
        sd_annual = max(MIN_TRIAL_SD, sd_annual)
    sr_star = expected_max_sharpe(n_trials, sd_annual / math.sqrt(ex.days_per_year)) if sd_annual is not None else None

    days, closes = session_closes(b)
    base = len(is_s) - 1

    def fit(trades, first, end):
        return market_fit(trades, days[first:end], closes[first:end], ex.capital, ex.days_per_year)

    rows = []
    for i, p in enumerate(combos):
        m = is_m[i]
        dsr = None
        if m is not None and sr_star is not None and math.isfinite(m.sharpe):
            v = probabilistic_sharpe(m.sharpe / math.sqrt(ex.days_per_year), sr_star, m.days, m.skew, m.kurtosis)
            dsr = None if math.isnan(v) else v
        rows.append({"params": p, "in_sample": _seven(m), **({"out_of_sample": _seven(oos_m[i])} if held_back else {}),
                     "dsr": dsr, "psr": (None if m is None or math.isnan(m.psr) else m.psr),
                     "ambiguous_bars": ambiguous[i],
                     "market": {"in_sample": fit(is_tr[i], 0, len(is_s)),
                                **({"out_of_sample": fit(oos_tr[i], base, len(days))} if held_back else {})}})

    out = {
        "combinations": n, "bars": b.n,
        "in_sample": {"first": is_s[0].isoformat(), "last": is_s[-1].isoformat(), "sessions": len(is_s)},
        **({"out_of_sample": {"first": oos_s[0].isoformat(), "last": oos_s[-1].isoformat(), "sessions": len(oos_s)}} if held_back else {}),
        "execution": ex.to_dict(),
        "deflated_sharpe": {"n_trials": n_trials, "prior_trials": prior_trials, "trial_sharpe_sd_annual": sd_annual,
                            "null_best_sharpe_annual": None if sr_star is None else sr_star * math.sqrt(ex.days_per_year)},
        "rows": rows,
    }

    if search_wide:
        out.update(search_checks(is_tr, combos, is_s, ex, walk_forward, pbo_blocks, seed))

    if extra_costs:
        for i in range(n):
            rows[i]["cost_stress"] = [
                {"extra_cost_per_trade": c,
                 "in_sample": _seven(_metrics([Trade(t.day, t.ts, t.pnl - c) for t in is_tr[i]], ex, is_w)),
                 **({"out_of_sample": _seven(_metrics([Trade(t.day, t.ts, t.pnl - c) for t in oos_tr[i]], ex, oos_w))} if held_back else {})}
                for c in extra_costs]

    if monte_carlo_runs:
        work = monte_carlo_runs * sum(len(t) for t in is_tr)
        if work > MAX_MC_WORK:
            raise BacktestError(f"Monte Carlo work {work:,} is above {MAX_MC_WORK:,}; lower the runs or the grid.")
        rng = np.random.default_rng(seed)
        for i in range(n):
            rows[i]["monte_carlo"] = monte_carlo(np.array([t.pnl for t in is_tr[i]]), ex.capital, monte_carlo_runs, rng)

    if regime_lookback:
        labels = session_regimes(b, regime_lookback)
        is_vols = np.array([labels[d]["vol"] for d in is_s if d in labels])
        if len(is_vols) >= 3:
            cuts = (float(np.percentile(is_vols, 100 / 3)), float(np.percentile(is_vols, 200 / 3)))
            out["regimes"] = {"lookback_sessions": regime_lookback, "vol_cuts": cuts,
                              "rule": "volatility terciles of in sample sessions; trend = sign of trailing return"}
            for i in range(n):
                rows[i]["regimes"] = {"in_sample": _regime_rows(is_tr[i], labels, cuts),
                                      **({"out_of_sample": _regime_rows(oos_tr[i], labels, cuts)} if held_back else {})}
        else:
            out["regimes"] = {"skipped": "not enough in sample sessions with a full lookback"}
    return out


MAX_CODE_COMBOS = 200


def code_trades(text: str, b: Bars) -> list[Trade]:
    """AI code trades, one `exit_time,pnl` per line. Each trade's day is the session of the last bar that opened
    at or before its exit time, the same session rule the templates use."""
    out = []
    for i, line in enumerate(x for x in text.splitlines() if x.strip()):
        ts_text, _, pnl_text = line.rpartition(",")
        try:
            t = datetime.fromisoformat(ts_text.strip().replace("Z", "+00:00"))
            pnl = float(pnl_text)
        except ValueError:
            raise BacktestError(f"Trade line {i + 1} is not exit_time,pnl: {line[:80]}")
        if t.tzinfo is None:
            t = t.replace(tzinfo=timezone.utc)
        if not math.isfinite(pnl):
            raise BacktestError(f"Trade line {i + 1} has a pnl that is not a finite number")
        us = int(t.timestamp() * 1_000_000)
        j = int(np.searchsorted(b.ts, us, side="right")) - 1
        if j < 0:
            raise BacktestError(f"Trade line {i + 1} exits before the first bar")
        out.append(Trade(b.session_date[int(b.session[j])], t.isoformat(), pnl, idx=i))
    out.sort(key=lambda x: (x.day, x.ts, x.idx))
    return out


def score_code_sets(combos: list[dict], trades_csv: list[str], b: Bars, ex: Execution) -> dict:
    """run_backtest for AI written code: the seven desk metrics per combination, DSR trials = combinations."""
    if not combos or len(combos) != len(trades_csv):
        raise BacktestError("Give one trade list per combination.")
    if len(combos) > MAX_CODE_COMBOS:
        raise BacktestError(f"{len(combos)} combinations; the limit for code is {MAX_CODE_COMBOS}. Split the grid.")
    rows, scored = [], []
    for p, text in zip(combos, trades_csv):
        tr = code_trades(text, b)
        m = compute_metrics(tr, ex.capital, ex.days_per_year, len(combos),
                            window=(b.session_date[0], b.session_date[-1])) if tr else None
        md = m.to_dict() if m else None
        scored.append(m)
        rows.append({
            "params": p,
            "metrics": {k: (md[k] if md else (0 if k == "total_trades" else None)) for k in SEVEN} | (
                {"profit_factor_infinite": md["profit_factor_infinite"], "net_pnl": md["net_pnl"], "dsr": md["dsr"]}
                if md else {"net_pnl": 0.0}),
            "exit_reasons": {},
            "ambiguous_bars": None,
        })
    grid_deflated_sharpe(rows, scored, ex.days_per_year)
    return {"template": "ai_code", "combinations": len(combos), "bars": b.n, "sessions": len(b.session_date),
            "first_session": b.session_date[0].isoformat(), "last_session": b.session_date[-1].isoformat(),
            "execution": ex.to_dict(), "rows": rows, "trades": None}


def validate_code_sets(combos: list[dict], trades_csv: list[str], b: Bars, ex: Execution, is_end: date, *,
                       walk_forward: dict | None = None, extra_costs: list[float] | None = None,
                       monte_carlo_runs: int = 0, regime_lookback: int | None = None,
                       pbo_blocks: int = 16, seed: int = 0, prior_trials: int = 0) -> dict:
    """validate_grid for AI written code: the sandbox ran the code once per combination and these are its trades."""
    if not combos or len(combos) != len(trades_csv):
        raise BacktestError("Give one trade list per combination.")
    if len(combos) > MAX_CODE_COMBOS:
        raise BacktestError(f"{len(combos)} combinations; the limit for code is {MAX_CODE_COMBOS}. Split the grid.")
    per_combo = [code_trades(t, b) for t in trades_csv]
    return {"template": "ai_code", **evaluate_trade_lists(
        combos, per_combo, [None] * len(combos), b, ex, is_end, walk_forward=walk_forward, extra_costs=extra_costs,
        monte_carlo_runs=monte_carlo_runs, regime_lookback=regime_lookback, pbo_blocks=pbo_blocks, seed=seed,
        prior_trials=prior_trials)}


def _walk_forward(is_tr: list[list[Trade]], combos: list[dict], is_s: list[date], ex: Execution, wf: dict) -> dict:
    """Walk forward inside the in sample window only, so the locked OOS window stays untouched.

    The IS sessions are cut into folds + 1 equal chunks. Fold k tests chunk k. It trains on chunk k-1
    (rolling) or chunks 0..k-1 (anchored), picks the combination with the highest `select_by` on the
    training chunk (ties go to the first in grid order), and records that combination's test metrics.
    """
    k, mode, key = wf["folds"], wf["mode"], wf["select_by"]
    if key not in SELECT_BY:
        raise BacktestError(f"select_by must be one of {', '.join(SELECT_BY)}")
    if mode not in ("rolling", "anchored"):
        raise BacktestError("walk forward mode must be rolling or anchored")
    chunks = np.array_split(np.arange(len(is_s)), k + 1)
    if min(len(c) for c in chunks) < 1:
        raise BacktestError("Too many walk forward folds for the in sample sessions.")
    folds, wfe_in, stitched = [], [], []
    for f in range(1, k + 1):
        tr_idx = chunks[f - 1] if mode == "rolling" else np.concatenate(chunks[:f])
        te_idx = chunks[f]
        tr_w = (is_s[tr_idx[0]], is_s[tr_idx[-1]])
        te_w = (is_s[te_idx[0]], is_s[te_idx[-1]])
        best, best_v = None, -math.inf
        for j, tr in enumerate(is_tr):
            seg = [t for t in tr if tr_w[0] <= t.day <= tr_w[1]]
            v = _metric_value(_metrics(seg, ex, tr_w), key)
            if v > best_v:
                best, best_v = j, v
        if best is None:
            folds.append({"fold": f, "train": [d.isoformat() for d in tr_w], "test": [d.isoformat() for d in te_w],
                          "chosen": None, "note": "no combination traded in the training window"})
            continue
        tr_seg = [t for t in is_tr[best] if tr_w[0] <= t.day <= tr_w[1]]
        te_seg = [t for t in is_tr[best] if te_w[0] <= t.day <= te_w[1]]
        stitched.extend(te_seg)
        folds.append({"fold": f, "train": [d.isoformat() for d in tr_w], "test": [d.isoformat() for d in te_w],
                      "chosen": combos[best], "train_value": None if not math.isfinite(best_v) else best_v,
                      "test_metrics": _seven(_metrics(te_seg, ex, te_w))})
        wfe_in.append((sum(t.pnl for t in tr_seg) / ex.capital, len(tr_idx),
                       sum(t.pnl for t in te_seg) / ex.capital, len(te_idx)))
    first_test = is_s[chunks[1][0]]
    return {
        "folds": folds, "mode": mode, "select_by": key, "n_folds": k,
        "efficiency": walk_forward_efficiency(wfe_in, ex.days_per_year) if wfe_in else None,
        "stitched_test": _seven(_metrics(stitched, ex, (first_test, is_s[-1]))),
        "distinct_choices": len({str(f["chosen"]) for f in folds if f.get("chosen")}),
    }


# ------------------------------------------------------------------ trade lists
def score_trades(trades: list[Trade], capital: float, days_per_year: int, *, is_end: date | None,
                 n_trials: int, trial_sharpe_sd_annual: float, extra_costs: list[float] | None,
                 monte_carlo_runs: int, seed: int = 0, sessions: list[date] | None = None) -> dict:
    """Desk metrics for a trade list from anywhere (AI written code, another platform), split at is_end.
    `sessions` are the days that were tested, when known; each period is then measured over all of its days."""
    ex = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="skip",
                   capital=capital, days_per_year=days_per_year)
    seg = {"all": trades}
    if is_end is not None:
        seg["in_sample"] = [t for t in trades if t.day <= is_end]
        seg["out_of_sample"] = [t for t in trades if t.day > is_end]
    days = sorted(sessions or [])
    inside = {"all": days, "in_sample": [d for d in days if is_end and d <= is_end],
              "out_of_sample": [d for d in days if is_end and d > is_end]}
    out: dict = {}
    for name, tr in seg.items():
        window = (inside[name][0], inside[name][-1]) if inside[name] else None
        m = _metrics(tr, ex, window, n_trials if name != "out_of_sample" else 1, trial_sharpe_sd_annual)
        row = _seven(m)
        if m is not None and name != "out_of_sample":
            row |= {"psr": None if math.isnan(m.psr) else m.psr, "dsr": None if math.isnan(m.dsr) else m.dsr,
                    "top5_share": m.top5_share, "longest_loss_streak": m.longest_loss_streak}
        if extra_costs:
            row["cost_stress"] = [{"extra_cost_per_trade": c,
                                   **_seven(_metrics([Trade(t.day, t.ts, t.pnl - c) for t in tr], ex, window))}
                                  for c in extra_costs]
        out[name] = row
    if monte_carlo_runs:
        base = seg.get("in_sample", trades)
        if monte_carlo_runs * len(base) > MAX_MC_WORK:
            raise ValueError("Monte Carlo work is too large; lower the runs.")
        out["monte_carlo"] = monte_carlo(np.array([t.pnl for t in base]), capital, monte_carlo_runs,
                                         np.random.default_rng(seed))
    out["n_trials"] = n_trials
    out["trial_sharpe_sd_annual"] = trial_sharpe_sd_annual
    return out


# ------------------------------------------------------------------ time of day profile
def _bh(p: np.ndarray) -> np.ndarray:
    """Benjamini Hochberg q values."""
    n = len(p)
    if n == 0:
        return p
    order = np.argsort(p)
    ranked = p[order] * n / (np.arange(n) + 1)
    q = np.minimum.accumulate(ranked[::-1])[::-1]
    out = np.empty(n)
    out[order] = np.minimum(q, 1.0)
    return out


def student_t_p(t: float, df: int) -> float:
    """Two sided p value of Student's t: the regularised incomplete beta I_x(df/2, 1/2) at x = df / (df + t^2),
    by Lentz's continued fraction. With a handful of sessions the normal curve calls noise significant."""
    x = df / (df + t * t)
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    a, b = df / 2.0, 0.5
    front = math.exp(math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log1p(-x))
    flip = x >= (a + 1) / (a + b + 2)          # the fraction converges on one side of this point
    if flip:
        a, b, x = b, a, 1 - x
    tiny = 1e-300
    c, d = 1.0, 1.0 / max(abs(1 - (a + b) * x / (a + 1)), tiny) * math.copysign(1, 1 - (a + b) * x / (a + 1))
    h = d
    for m in range(1, 300):
        for num in (m * (b - m) * x / ((a + 2 * m - 1) * (a + 2 * m)),
                    -(a + m) * (a + b + m) * x / ((a + 2 * m) * (a + 2 * m + 1))):
            d = 1 + num * d
            d = 1 / (d if abs(d) > tiny else tiny)
            c = 1 + num / c
            c = c if abs(c) > tiny else tiny
            h *= d * c
        if abs(d * c - 1) < 1e-14:
            break
    part = front * h / a
    return min(1.0, max(0.0, 1 - part if flip else part))


def _stats(x: np.ndarray) -> dict:
    n = len(x)
    if n == 0:
        return {"n": 0, "mean_bps": None, "sd_bps": None, "t_stat": None, "p_value": None, "hit_rate": None}
    mu = float(x.mean())
    sd = float(x.std(ddof=1)) if n > 1 else 0.0
    t = mu / (sd / math.sqrt(n)) if sd > 0 else None
    p = student_t_p(t, n - 1) if t is not None else None
    return {"n": n, "mean_bps": mu * 1e4, "sd_bps": sd * 1e4, "t_stat": t, "p_value": p,
            "hit_rate": float((x > 0).mean() * 100)}


def time_of_day_profile(t, tz: str, bucket_minutes: int, return_kind: str, group: str,
                        is_end: date | None, fdr_alpha: float) -> dict:
    """Average log return per time of day bucket (or per weekday), one observation per session per bucket.

    return_kind:
      bar             ln(close / open) of each bar, so gaps between bars are left out
      close_to_close  ln(close / previous bar close); the first bar of a session carries the overnight gap
    Bars are grouped by the local time (in tz) of their open, floored to bucket_minutes. A session's value
    for a bucket is the sum of its bars' log returns in that bucket. Each bucket's t stat is mean / (sd / sqrt n)
    across sessions, its p value two sided from Student's t with n - 1 degrees of freedom, and q values are Benjamini Hochberg across the
    in sample buckets. A bucket is flagged when its in sample q value is at or below fdr_alpha; held_out_of_sample
    says whether the out of sample mean has the same sign.
    """
    import duckdb

    if return_kind not in ("bar", "close_to_close"):
        raise BacktestError("return_kind must be bar or close_to_close")
    if group not in ("time_of_day", "weekday"):
        raise BacktestError("group must be time_of_day or weekday")
    if t.num_rows < 2:
        raise BacktestError("No bars for that market, symbol, timeframe and date range.")
    con = duckdb.connect()
    con.register("t", t)
    ret = "ln(close / open)" if return_kind == "bar" else "ln(close / lag(close) OVER (ORDER BY ts))"
    key = (f"CAST(floor((hour(lt) * 60 + minute(lt)) / {int(bucket_minutes)}) * {int(bucket_minutes)} AS INTEGER)"
           if group == "time_of_day" else "CAST(isodow(session_date) AS INTEGER)")
    try:
        rows = con.execute(f"""
            WITH b AS (SELECT session_date, timezone($tz, ts) AS lt, {ret} AS r FROM t WHERE open > 0 AND close > 0)
            SELECT session_date, {key} AS k, sum(r) AS r FROM b WHERE r IS NOT NULL
            GROUP BY 1, 2 ORDER BY 2, 1""", {"tz": tz}).fetchall()
    except duckdb.Error as e:
        raise BacktestError(f"Could not use time zone {tz}: {e}") from None
    by: dict[int, list[tuple[date, float]]] = {}
    for d, k, r in rows:
        by.setdefault(int(k), []).append((d, float(r)))
    keys = sorted(by)
    res = []
    for k in keys:
        xs = by[k]
        a = np.array([r for d, r in xs if is_end is None or d <= is_end])
        o = np.array([r for d, r in xs if is_end is not None and d > is_end])
        label = f"{k // 60:02d}:{k % 60:02d}" if group == "time_of_day" else \
            ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][k - 1]
        res.append({"bucket": label, "in_sample": _stats(a), "out_of_sample": _stats(o) if is_end else None})
    pv = np.array([r["in_sample"]["p_value"] if r["in_sample"]["p_value"] is not None else 1.0 for r in res])
    q = _bh(pv)
    flagged = 0
    held = 0
    for r, qv in zip(res, q):
        r["in_sample"]["q_value"] = float(qv)
        r["flagged"] = bool(qv <= fdr_alpha and r["in_sample"]["n"] > 1)
        r["small_sample"] = r["in_sample"]["n"] < 30
        if is_end is not None and r["flagged"]:
            om, im = r["out_of_sample"]["mean_bps"], r["in_sample"]["mean_bps"]
            r["held_out_of_sample"] = om is not None and im is not None and (om > 0) == (im > 0) and om != 0
            held += r["held_out_of_sample"]
        flagged += r["flagged"]
    sessions = sorted({d for xs in by.values() for d, _ in xs})
    return {
        "group": group, "bucket_minutes": bucket_minutes if group == "time_of_day" else None, "tz": tz,
        "return_kind": return_kind, "fdr_alpha": fdr_alpha, "tests": len(res),
        "sessions": len(sessions), "first_session": sessions[0].isoformat(), "last_session": sessions[-1].isoformat(),
        "is_end": is_end.isoformat() if is_end else None,
        "flagged_in_sample": flagged, "flagged_and_held_out_of_sample": held if is_end else None,
        "buckets": res,
    }
