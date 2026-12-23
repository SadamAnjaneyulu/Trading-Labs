"""The daily edge search: a list of rules, every setting tested on in sample sessions, survivors attacked.

  python -m engine.search run    --plan searches/daily.json [--max-minutes 660] [--workers 4]
  python -m engine.search report --plan searches/daily.json
  python -m engine.search count  --plan searches/daily.json        how many settings the list holds

A setting is one market, bar size, rule and set of parameter values. It is run once: its result is kept in the
lake, so a later run only does what is new. If the bars up to is_end, the hours or the costs change, the kept
results no longer answer the question and are run again. Every setting ever run counts as a try, once.

A setting passes only if, in this order, it makes money after costs (the site's rule), its deflated Sharpe with
every try so far reaches the limit, it passes the look ahead, overfitting, walk forward and cost stress checks,
its neighbouring settings make money, and it makes money unchanged on the other indices.

No session after the plan's is_end is ever traded, so held back days are not used up. Nothing here ranks a best.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import multiprocessing
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import asdict
from datetime import date, datetime, timezone
from functools import lru_cache

import numpy as np

from .backtest import MAX_COMBOS, MIN_TRIAL_SD, SEVEN, Bars, Execution, expand_grid, head_bars, simulate
from .checks import _rule_checks, _rule_status, run_checks
from .lake import Lake
from .metrics import compute_metrics, expected_max_sharpe, probabilistic_sharpe
from .robustness import nearby_settings, other_indices

PER_YEAR = 252


def _split_grid(template: str, grid: dict) -> list[dict]:
    """Grids of at most MAX_COMBOS settings each, the most the overfitting check can judge at once."""
    if len(expand_grid(template, grid, 10**9)) <= MAX_COMBOS:
        return [grid]
    key = max((k for k in grid if isinstance(grid[k], list)), key=lambda k: len(grid[k]))
    return [g for v in grid[key] for g in _split_grid(template, grid | {key: v})]


def ideas(plan: dict) -> list[dict]:
    return [{"market": m["name"], "minutes": mins, "template": r["template"], "grid": g}
            for m in plan["markets"] for mins in plan["minutes"] for r in plan["rules"] for g in _split_grid(r["template"], r["params"])]


def _key(*parts) -> str:
    return hashlib.sha1(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:16]


def _setting(idea: dict, params: dict) -> str:
    return _key(idea["market"], idea["minutes"], idea["template"], params)


def _market(plan: dict, name: str) -> dict:
    return next(m for m in plan["markets"] if m["name"] == name)


@lru_cache(maxsize=8)
def _read(root: str, market: str, symbol: str, minutes: int, hours: str) -> Bars:
    lake = Lake(root)
    t = lake.resample_bars(market, symbol, "1m", minutes, hours=hours)
    return Bars.from_table(t)


def load(plan: dict, lake: Lake, name: str, minutes: int) -> tuple[Bars, Execution]:
    """One index's bars and costs. The costs the plan leaves open are filled from the first price, as the site does."""
    m = _market(plan, name)
    b = _read(lake.root, m["market"], m["symbol"], minutes, plan["hours"])
    ex = dict(m["execution"])
    first = float(b.o[0])
    if ex.get("slippage_points") is None:
        ex["slippage_points"] = first * 0.0001
    if ex.get("capital") is None:
        ex["capital"] = ex["point_value"] * ex["contracts"] * first
    return b, Execution(intrabar="stop_first", **ex)


def _in_sample(b: Bars, is_end: date) -> Bars:
    return head_bars(b, sum(d <= is_end for d in b.session_date))


def fingerprints(plan: dict, lake: Lake) -> dict[int, str]:
    """For each bar size, a mark that changes when anything its kept results depend on changes: the in sample bars of
    every index (the other indices check reads them all), the hours or the costs."""
    out = {}
    for minutes in plan["minutes"]:
        seen = []
        for m in plan["markets"]:
            full, ex = load(plan, lake, m["name"], minutes)
            d = _in_sample(full, date.fromisoformat(plan["is_end"]))
            if not len(d.o):
                raise ValueError(f"{m['name']} has no {minutes}m bars up to {plan['is_end']}")
            seen.append([m["name"], len(d.o), int(d.ts[0]), int(d.ts[-1]),
                         *(float(x.sum()) for x in (d.o, d.h, d.l, d.c)), asdict(ex)])
        out[minutes] = _key(plan["is_end"], plan["hours"], seen)
    return out


def run_idea(plan: dict, root: str, idea: dict, skip: frozenset) -> list[dict]:
    """Every setting of one grid not run before, on the sessions up to is_end."""
    combos = expand_grid(idea["template"], idea["grid"])
    todo = [(n, p) for n, p in enumerate(combos, 1) if _setting(idea, p) not in skip]
    if not todo:
        return []
    full, ex = load(plan, Lake(root), idea["market"], idea["minutes"])
    b = _in_sample(full, date.fromisoformat(plan["is_end"]))
    first, last = b.session_bounds()
    window, cache, rows = (b.session_date[0], b.session_date[-1]), {}, []
    for n, p in todo:
        trades = [t for t, _ in simulate(idea["template"], p, b, ex, first, last, cache)[0]]
        m = compute_metrics(trades, ex.capital, ex.days_per_year, window=window) if trades else None
        d = m.to_dict() if m else {}
        rows.append({"id": _setting(idea, p), "n": n, "params": p, "total_trades": 0,
                     **{k: d.get(k) for k in SEVEN if d}, "profit_factor_infinite": bool(d.get("profit_factor_infinite")),
                     "days": d.get("days"), "skew": d.get("skew"), "kurtosis": d.get("kurtosis")})
    return rows


def _stored(plan: dict, lake: Lake, prints: dict[int, str]) -> tuple[list[tuple[dict, dict]], int]:
    """(idea, row) for every setting run on today's data and costs, and how many settings were ever tried."""
    root = f"search/{plan['name']}/results/"
    out, seen, tried = [], set(), set()
    for key, _ in sorted(lake.store.list(root)):
        saved = json.loads(lake.store.get(key))
        print_of = prints.get(saved["idea"]["minutes"])
        current = print_of is not None and key.startswith(f"{root}{print_of}/")
        for row in saved["rows"]:
            tried.add(row["id"])
            if current and row["id"] not in seen:
                seen.add(row["id"])
                out.append((saved["idea"], row))
    return out, len(tried)


def run(plan: dict, lake: Lake, max_minutes: float = 660, workers: int = 1, now=time.monotonic) -> dict:
    started = now()
    prints = fingerprints(plan, lake)
    done = frozenset(row["id"] for _, row in _stored(plan, lake, prints)[0])
    todo = [(i, len(s)) for i in ideas(plan) if (s := [p for p in expand_grid(i["template"], i["grid"]) if _setting(i, p) not in done])]
    ran = 0

    def keep(idea: dict, rows: list[dict]):
        nonlocal ran
        if rows:
            name = _key(idea, [r["id"] for r in rows])
            body = json.dumps({"idea": idea, "rows": rows}, allow_nan=False).encode()
            lake.store.put(f"search/{plan['name']}/results/{prints[idea['minutes']]}/{name}.json", body)
            ran += len(rows)
            print(f"{ran} settings run, {idea['template']} on {idea['market']} {idea['minutes']}m done", flush=True)

    def late() -> bool:
        return now() - started > max_minutes * 60

    if workers > 1:
        # spawn, not fork: the parent has already opened the lake, and its connections must not be shared
        with ProcessPoolExecutor(workers, mp_context=multiprocessing.get_context("spawn")) as pool:
            jobs = {pool.submit(run_idea, plan, lake.root, i, done): i for i, _ in todo}
            for f in as_completed(jobs):        # parallel, so grids finish out of order
                if not f.cancelled():
                    keep(jobs[f], f.result())
                if late():                      # start no more; the ones running are still kept
                    for other in jobs:
                        other.cancel()
    else:
        for idea, _ in todo:
            if late():
                break
            keep(idea, run_idea(plan, lake.root, idea, done))
    return {"ran": ran, "left": sum(n for _, n in todo) - ran}


def _attack(plan: dict, lake: Lake, idea: dict, row: dict, tries: int, print_of: str) -> dict:
    """The harder checks on one survivor, stopping at the first that fails. Kept, since none depends on later tries."""
    how = _key(plan["rule"], plan["limits"], plan["stress_multiple"])
    where = f"search/{plan['name']}/checks/{print_of}/{how}/{row['id']}.json"
    saved = lake.store.get(where)
    if saved:
        return json.loads(saved)
    b, ex = load(plan, lake, idea["market"], idea["minutes"])
    is_end = date.fromisoformat(plan["is_end"])
    size = len(expand_grid(idea["template"], idea["grid"]))
    r = run_checks(idea["template"], idea["grid"], b, ex, is_end, row["n"], rule=plan["rule"], hold=True,
                   limits=plan["limits"] | {"dsr": None},      # applied in the report, with every try so far
                   prior_trials=max(0, tries - size), stress_multiple=plan["stress_multiple"])
    failed = next((s["key"] for s in r["steps"][:-1] if s["status"] != "pass"), None)
    if failed is None:
        step = nearby_settings(idea["template"], row["params"], b, ex, is_end, grid=idea["grid"])
        failed = None if step["status"] == "pass" else "nearby_settings"
    if failed is None:
        others = {m["name"]: load(plan, lake, m["name"], idea["minutes"]) for m in plan["markets"] if m["name"] != idea["market"]}
        step = other_indices(idea["template"], row["params"], others, is_end)
        failed = None if step["status"] == "pass" else "other_indices"
    out = {"failed": failed}
    lake.store.put(where, json.dumps(out).encode())
    return out


def report(plan: dict, lake: Lake) -> dict:
    prints = fingerprints(plan, lake)
    stored, ever = _stored(plan, lake, prints)
    tries = plan["prior_trials"] + ever
    sharpes = [r["sharpe"] for _, r in stored if r.get("sharpe") is not None]
    spread = max(MIN_TRIAL_SD, float(np.std(sharpes, ddof=1))) if len(sharpes) >= 2 else MIN_TRIAL_SD
    bar = expected_max_sharpe(max(tries, 1), spread / math.sqrt(PER_YEAR))
    failed_at: dict[str, int] = {}
    passed, every = [], []
    for idea, row in stored:
        metrics = {k: row.get(k) for k in SEVEN}
        rule = _rule_checks(metrics | {"profit_factor_infinite": row["profit_factor_infinite"]}, plan["rule"])
        dsr = None
        if _rule_status(rule, "all") != "pass":
            where = "profit_after_costs"
        else:
            if row["sharpe"] is not None:
                v = probabilistic_sharpe(row["sharpe"] / math.sqrt(PER_YEAR), bar, row["days"], row["skew"], row["kurtosis"])
                dsr = None if math.isnan(v) else v
            if dsr is None or dsr < plan["limits"]["dsr"]:
                where = "deflated_sharpe"
            else:
                where = _attack(plan, lake, idea, row, tries, prints[idea["minutes"]])["failed"]
        every.append({"market": idea["market"], "minutes": idea["minutes"], "template": idea["template"],
                      "settings": ", ".join(f"{k} {v}" for k, v in row["params"].items()), **metrics,
                      "failed_at": where or ""})
        if where:
            failed_at[where] = failed_at.get(where, 0) + 1
        else:
            passed.append({"market": idea["market"], "minutes": idea["minutes"], "template": idea["template"],
                           "params": row["params"], "dsr": dsr, **metrics})
    return {"tries": tries, "settings_run": len(stored), "luck_sharpe": bar * math.sqrt(PER_YEAR),
            "failed_at": failed_at, "passed": passed, "every": every, "is_end": plan["is_end"]}


def as_text(r: dict, listed: int) -> str:
    order = ["profit_after_costs", "deflated_sharpe", "backtest", "lookahead", "overfitting", "walk_forward", "stress",
             "nearby_settings", "other_indices"]
    lines = ["# Daily edge search", "",
             f"- Settings run: {r['settings_run']:,} of {listed:,} listed. Tries counted: {r['tries']:,}.",
             f"- Best Sharpe that luck alone typically gives at this many tries: {r['luck_sharpe']:.2f}.",
             f"- In sample only, up to {r['is_end']}. Held back days were not used.",
             f"- **Passed every check: {len(r['passed'])}**", "", "Where the rest failed:", ""]
    lines += [f"- {k.replace('_', ' ')}: {r['failed_at'][k]:,}" for k in order if k in r["failed_at"]]
    for p in r["passed"]:
        settings = ", ".join(f"{k} {v}" for k, v in p["params"].items())
        lines += ["", f"## {p['template'].replace('_', ' ')} on {p['market']}, {p['minutes']}m", "", settings, "",
                  f"Trades {p['total_trades']}, win rate {p['win_rate']:.1f}%, profit factor {p['profit_factor'] or math.inf:.2f}, "
                  f"Sharpe {p['sharpe']:.2f}, return {p['return_pct']:.2f}%, max drawdown {p['max_drawdown_pct']:.2f}%, "
                  f"trades a day {p['trades_per_day']:.2f}. Deflated Sharpe {p['dsr']:.3f}."]
    return "\n".join(lines) + "\n"


def as_csv(r: dict) -> str:
    """Every setting with its seven results and the step it failed at (empty: it passed)."""
    out = io.StringIO()
    w = csv.DictWriter(out, ["market", "minutes", "template", "settings", *SEVEN, "failed_at"], lineterminator="\n")
    w.writeheader()
    w.writerows(r["every"])
    return out.getvalue()


def listed(plan: dict) -> int:
    return sum(len(expand_grid(i["template"], i["grid"])) for i in ideas(plan))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="engine.search")
    ap.add_argument("action", choices=["run", "report", "count"])
    ap.add_argument("--plan", required=True)
    ap.add_argument("--max-minutes", type=float, default=660)
    ap.add_argument("--workers", type=int, default=1)
    a = ap.parse_args(argv)
    with open(a.plan) as f:
        plan = json.load(f)
    if a.action == "count":
        print(f"{listed(plan):,} settings in {len(ideas(plan))} grids")
        return 0
    lake = Lake.from_env()
    if a.action == "run":
        print(json.dumps(run(plan, lake, a.max_minutes, a.workers)))
    r = report(plan, lake)
    text = as_text(r, listed(plan))
    today = f"{datetime.now(timezone.utc):%Y-%m-%d}"
    lake.store.put(f"search/{plan['name']}/report-{today}.md", text.encode())
    lake.store.put(f"search/{plan['name']}/settings-{today}.csv", as_csv(r).encode())
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
