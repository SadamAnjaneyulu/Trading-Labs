"""The daily edge search: a list of rules, each alone and under market conditions, tested on in sample sessions.

  python -m engine.search run    --plan searches/daily.json [--max-minutes 660] [--workers 4]
  python -m engine.search report --plan searches/daily.json
  python -m engine.search count  --plan searches/daily.json        how many settings the list holds

A setting is one index, bar size, rule, set of parameter values and mix of conditions (engine.conditions). It is run
once: its result is kept in the lake, so a later run only does what is new. If the bars up to is_end, the hours, the
costs, the conditions' days or the engine code that trades and scores them change, the kept results no longer answer
the question and are run again. Every setting ever run counts as a try, once.

A setting passes only if, in this order, it makes money after costs (the site's rule), its deflated Sharpe with
every try so far reaches the limit, it passes the look ahead, overfitting, walk forward and cost stress checks,
its neighbouring settings make money, and it makes money unchanged on the other indices.

No session after the plan's is_end is ever traded or read by a condition, so held back days are not used up.
Nothing here ranks a best.
"""
from __future__ import annotations

import argparse
import hashlib
import inspect
import io
import json
import math
import multiprocessing
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import asdict
from datetime import date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from . import backtest, checks, conditions, market, metrics, research, robustness, trades, validation
from .backtest import MAX_COMBOS, MAX_WORK, MIN_TRIAL_SD, SEVEN, BacktestError, Bars, Execution, expand_grid, head_bars, simulate
from .checks import run_checks
from .conditions import Days, Filter, days_of, label, mixes, states
from .lake import Lake
from .metrics import expected_max_sharpe
from .robustness import nearby_settings, other_indices

PER_YEAR = 252
KEPT = (*SEVEN, "days", "skew", "kurtosis")
ORDER = ["profit_after_costs", "deflated_sharpe", "backtest", "lookahead", "overfitting", "walk_forward", "stress",
         "nearby_settings", "other_indices", "could_not_check", "not_checked_yet"]
# The engine code a kept answer depends on. A change to any of it, such as how an order is filled, makes it old.
RESULT_CODE = (backtest, conditions, market, trades)
CHECK_CODE = (checks, robustness, research, validation, metrics)


# ------------------------------------------------------------------ the list
def _most(minutes: int) -> int:
    """The most settings the site's checks can run together on bars this small, with room for 2,000 sessions."""
    return min(MAX_COMBOS, MAX_WORK // (375 // minutes * 2000))


def _split_grid(template: str, grid: dict, most: int) -> list[dict]:
    """Grids of at most `most` settings each, which the overfitting check can judge at once."""
    if len(expand_grid(template, grid, 10**9)) <= most:
        return [grid]
    key = max((k for k in grid if isinstance(grid[k], list)), key=lambda k: len(grid[k]))
    return [g for v in grid[key] for g in _split_grid(template, grid | {key: v}, most)]


def ideas(plan: dict) -> list[dict]:
    """Each grid run together, with the whole list of values its rule was given (which a split grid no longer shows)."""
    return [{"market": m["name"], "minutes": mins, "template": r["template"], "grid": g, "rule": r["params"]}
            for m in plan["markets"] for mins in plan["minutes"] for r in plan["rules"]
            for g in _split_grid(r["template"], r["params"], _most(mins))]


def condition_mixes(plan: dict) -> list:
    c = plan.get("conditions")
    return mixes(c["at_once"], c.get("use")) if c else [()]


def listed(plan: dict) -> int:
    return sum(len(expand_grid(i["template"], i["grid"])) for i in ideas(plan)) * len(condition_mixes(plan))


def _key(*parts) -> str:
    return hashlib.sha1(json.dumps(parts, sort_keys=True).encode()).hexdigest()[:16]


def _setting(idea: dict, params: dict) -> str:
    return _key(idea["market"], idea["minutes"], idea["template"], params)


def _market(plan: dict, name: str) -> dict:
    return next(m for m in plan["markets"] if m["name"] == name)


# ------------------------------------------------------------------ data
@lru_cache(maxsize=16)
def _read(root: str, market: str, symbol: str, minutes: int, hours: str) -> Bars:
    return Bars.from_table(Lake(root).resample_bars(market, symbol, "1m", minutes, hours=hours))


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


@lru_cache(maxsize=16)
def _days(root: str, market: str, symbol: str, hours: str, is_end: str) -> Days:
    last = date.fromisoformat(is_end)
    # an end date means midnight UTC at its start, so ask for one day more and keep the sessions up to is_end
    t = Lake(root).read_bars(market, symbol, "1m", end=(last + timedelta(days=1)).isoformat(), hours=hours)
    return days_of(t.filter(pc.less_equal(t["session_date"], pa.scalar(last, pa.date32()))))


@lru_cache(maxsize=16)
def _states(root: str, plan_json: str, name: str) -> tuple:
    """(dates, flags) of one index's conditions, from days up to is_end only."""
    plan = json.loads(plan_json)
    m = _market(plan, name)
    at = lambda market, symbol: _days(root, market, symbol, plan["hours"], plan["is_end"])
    own = at(m["market"], m["symbol"])
    if not plan.get("conditions"):
        return own.date, {}
    other = _market(plan, m["other"])
    vix = at("nse", plan["conditions"]["vix"])
    if not vix.date:
        raise ValueError(f"no {plan['conditions']['vix']} bars up to {plan['is_end']}")
    return own.date, states(own, at(other["market"], other["symbol"]), vix)


def filter_for(plan: dict, lake: Lake, name: str) -> Filter:
    dates, flags = _states(lake.root, json.dumps(plan, sort_keys=True), name)
    return Filter(dates, flags, condition_mixes(plan))


def _code(modules) -> str:
    return _key(*(inspect.getsource(m) for m in modules))


def fingerprints(plan: dict, lake: Lake) -> dict[int, str]:
    """For each bar size, a mark that changes when anything its kept results depend on changes: the in sample bars of
    every index (the other indices check reads them all), the hours, the costs, the conditions' days or the code
    that trades and scores them."""
    days = []
    if plan.get("conditions"):
        for m in plan["markets"]:
            dates, flags = _states(lake.root, json.dumps(plan, sort_keys=True), m["name"])
            seen = hashlib.sha1("".join(map(str, dates)).encode())
            for key in sorted(flags):
                seen.update(np.packbits(flags[key]).tobytes())
            days.append(seen.hexdigest())
    out = {}
    for minutes in plan["minutes"]:
        seen = []
        for m in plan["markets"]:
            full, ex = load(plan, lake, m["name"], minutes)
            d = _in_sample(full, date.fromisoformat(plan["is_end"]))
            if not len(d.o):
                raise ValueError(f"{m['name']} has no {minutes}m bars up to {plan['is_end']}")
            bars = hashlib.sha1("".join(map(str, d.session_date)).encode())
            for x in (d.ts, d.session, d.o, d.h, d.l, d.c):
                bars.update(np.ascontiguousarray(x).tobytes())
            seen.append([m["name"], bars.hexdigest(), asdict(ex)])
        out[minutes] = _key(plan["is_end"], plan["hours"], seen, days, _code(RESULT_CODE))
    return out


# ------------------------------------------------------------------ running
def run_idea(plan: dict, root: str, idea: dict, params: list[dict]) -> bytes:
    """These settings of one grid, each alone and under every mix of conditions, on the sessions up to is_end."""
    lake = Lake(root)
    full, ex = load(plan, lake, idea["market"], idea["minutes"])
    b = _in_sample(full, date.fromisoformat(plan["is_end"]))
    first, last = b.session_bounds()
    window = (b.session_date[0], b.session_date[-1])
    f, cache = filter_for(plan, lake, idea["market"]), {}
    out = {k: np.empty((len(params), len(f.mixes)), dtype=np.float32) for k in KEPT}
    for n, p in enumerate(params):
        trades = simulate(idea["template"], p, b, ex, first, last, cache)[0]
        scored = f.score(trades, ex.capital, window, ex.days_per_year)
        for k in KEPT:
            out[k][n] = scored[k]
    meta = {"idea": idea, "params": params, "mixes": [label(m) for m in f.mixes]}
    buf = io.BytesIO()
    np.savez_compressed(buf, meta=np.array(json.dumps(meta)), **out)
    return buf.getvalue()


def _chunks(plan: dict, lake: Lake):
    """(key, meta, arrays) of every kept chunk of results."""
    for key, _ in sorted(lake.store.list(f"search/{plan['name']}/results/")):
        with np.load(io.BytesIO(lake.store.get(key)), allow_pickle=False) as z:
            yield key, json.loads(str(z["meta"])), {k: z[k] for k in KEPT}


def _stored(plan: dict, lake: Lake, prints: dict[int, str]) -> tuple[list, int]:
    """The results that answer this plan on today's data, and how many settings were ever tried.

    Each result is (idea, params, {metric: one value per mix of the plan}). The idea is the one the plan lists the
    setting in now, so it is checked against the grid as it is, not as it was when it was run.
    """
    wanted = [label(m) for m in condition_mixes(plan)]
    listed_in = {_setting(i, p): i for i in ideas(plan) for p in expand_grid(i["template"], i["grid"])}
    out, have, tried = [], set(), {}
    for key, meta, arrays in _chunks(plan, lake):
        idea = meta["idea"]
        ids = [_setting(idea, p) for p in meta["params"]]
        for i in ids:
            tried.setdefault(i, set()).update(meta["mixes"])
        if idea["minutes"] not in prints or f"/results/{prints[idea['minutes']]}/" not in key:
            continue
        col = {name: n for n, name in enumerate(meta["mixes"])}
        if any(w not in col for w in wanted):
            continue
        cols = [col[w] for w in wanted]
        for row, i in enumerate(ids):
            if i not in have and i in listed_in:
                have.add(i)
                out.append((listed_in[i], meta["params"][row], {k: arrays[k][row, cols] for k in KEPT}))
    return out, sum(len(s) for s in tried.values())


def run(plan: dict, lake: Lake, max_minutes: float = 660, workers: int = 1, now=time.monotonic) -> dict:
    started = now()
    prints = fingerprints(plan, lake)
    done = {_setting(idea, p) for idea, p, _ in _stored(plan, lake, prints)[0]}
    todo = [(i, s) for i in ideas(plan) if (s := [p for p in expand_grid(i["template"], i["grid"]) if _setting(i, p) not in done])]
    width = len(condition_mixes(plan))
    total, ran = sum(len(s) for _, s in todo) * width, 0

    def keep(idea: dict, params: list[dict], body: bytes):
        nonlocal ran
        name = _key(idea, params, [label(m) for m in condition_mixes(plan)])
        lake.store.put(f"search/{plan['name']}/results/{prints[idea['minutes']]}/{name}.npz", body)
        ran += len(params) * width
        print(f"{ran:,} of {total:,} settings run, {idea['template']} on {idea['market']} {idea['minutes']}m done", flush=True)

    def late() -> bool:
        return now() - started > max_minutes * 60

    if workers > 1:
        # spawn, not fork: the parent has already opened the lake, and its connections must not be shared
        with ProcessPoolExecutor(workers, mp_context=multiprocessing.get_context("spawn")) as pool:
            jobs = {pool.submit(run_idea, plan, lake.root, i, s): (i, s) for i, s in todo}
            for f in as_completed(jobs):        # parallel, so grids finish out of order
                if not f.cancelled():
                    keep(*jobs[f], f.result())
                if late():                      # start no more; the ones running are still kept
                    for other in jobs:
                        other.cancel()
    else:
        for idea, params in todo:
            if late():
                break
            keep(idea, params, run_idea(plan, lake.root, idea, params))
    return {"ran": ran, "left": total - ran}


# ------------------------------------------------------------------ judging
def _attack(plan: dict, lake: Lake, idea: dict, params: dict, mix: int, where: str, tries: int) -> str | None:
    """The harder checks on one survivor, stopping at the first that fails. None when it passes them all."""
    saved = lake.store.get(where)
    if saved:
        return json.loads(saved)["failed"]
    b, ex = load(plan, lake, idea["market"], idea["minutes"])
    is_end = date.fromisoformat(plan["is_end"])
    combos = expand_grid(idea["template"], idea["grid"])

    def limit(name: str):
        f = filter_for(plan, lake, name)
        return lambda trades: f.keep(trades, mix)

    r = run_checks(idea["template"], idea["grid"], b, ex, is_end, combos.index(params) + 1, rule=plan["rule"], hold=True,
                   limit_to=limit(idea["market"]),
                   limits=plan["limits"] | {"dsr": None},      # applied in the report, with every try so far
                   prior_trials=max(0, tries - len(combos)), stress_multiple=plan["stress_multiple"])
    failed = next((s["key"] for s in r["steps"][:-1] if s["status"] != "pass"), None)
    if failed is None:
        step = nearby_settings(idea["template"], params, b, ex, is_end, grid=idea["rule"], limit_to=limit(idea["market"]))
        failed = None if step["status"] == "pass" else "nearby_settings"
    if failed is None:
        names = [m["name"] for m in plan["markets"] if m["name"] != idea["market"]]
        step = other_indices(idea["template"], params, {n: load(plan, lake, n, idea["minutes"]) for n in names}, is_end,
                             limit_to={n: limit(n) for n in names})
        failed = None if step["status"] == "pass" else "other_indices"
    lake.store.put(where, json.dumps({"failed": failed}).encode())
    return failed


def _meets(values: dict[str, np.ndarray], rule: list[dict]) -> np.ndarray:
    """Which results meet every line of the rule. A value that could not be measured never does."""
    ok = np.ones(len(values["sharpe"]), dtype=bool)
    for r in rule:
        v = values[r["metric"]]
        ok &= {">": v > r["value"], ">=": v >= r["value"], "<=": v <= r["value"]}[r["op"]]
    return ok


def _deflated(values: dict[str, np.ndarray], bar: float | np.ndarray) -> np.ndarray:
    """metrics.probabilistic_sharpe for many results at once, against the Sharpe per day that luck reaches."""
    sr = values["sharpe"].astype(float) / math.sqrt(PER_YEAR)
    with np.errstate(invalid="ignore", divide="ignore"):
        den = 1 - values["skew"] * sr + (values["kurtosis"] - 1) / 4 * sr * sr
        z = (sr - bar) * np.sqrt(values["days"] - 1.0) / np.sqrt(den)
    z = np.where((den > 0) & (values["days"] >= 2), z, np.nan)
    return 0.5 * (1 + np.frompyfunc(math.erf, 1, 1)(z / math.sqrt(2)).astype(float))


def report(plan: dict, lake: Lake, max_minutes: float = 660, now=time.monotonic) -> dict:
    """Judge every kept result, write each with its seven numbers and the step it failed at, and count."""
    started = now()
    prints = fingerprints(plan, lake)
    stored, tried = _stored(plan, lake, prints)
    tries = plan["prior_trials"] + tried
    wanted = condition_mixes(plan)
    names = [label(m) for m in wanted]
    # The bar a deflated Sharpe is measured against is the spread of Sharpe across tries times how far the best of
    # that many tries reaches. "all" takes the spread of every kept result, as the site does across a grid. "noise"
    # takes the spread luck alone gives over that many days, so rules that lose steadily to costs do not widen it.
    by_noise = {"all": False, "noise": True}[plan.get("spread", "all")]
    reach = expected_max_sharpe(max(tries, 1), 1.0)
    sharpes = np.concatenate([v["sharpe"] for _, _, v in stored]) if stored else np.zeros(0)
    sharpes = sharpes[np.isfinite(sharpes)].astype(float)
    spread = max(MIN_TRIAL_SD, float(sharpes.std(ddof=1))) if len(sharpes) >= 2 else MIN_TRIAL_SD
    luck: dict[str, float] = {}
    how = _key(plan["rule"], plan["limits"], plan["stress_multiple"], _code(CHECK_CODE))
    failed_at: dict[str, int] = {}
    passed = []
    schema = pa.schema([("market", pa.string()), ("minutes", pa.int32()), ("template", pa.string()),
                        ("settings", pa.string()), ("condition", pa.string()), *((k, pa.float32()) for k in SEVEN),
                        ("failed_at", pa.string())])
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "settings.parquet"
        waiting: list = []
        with pq.ParquetWriter(path, schema, compression="zstd") as out:
            for idea, params, values in stored:
                profit = _meets(values, plan["rule"])
                wide = np.maximum(MIN_TRIAL_SD, np.sqrt(PER_YEAR / np.maximum(values["days"] - 1.0, 1))) if by_noise else spread
                bar = reach * wide / math.sqrt(PER_YEAR)
                luck[idea["market"]] = float(np.median(bar)) * math.sqrt(PER_YEAR)
                dsr = _deflated(values, bar)
                lucky = profit & ~(dsr >= plan["limits"]["dsr"])
                where = np.full(len(wanted), "", dtype=object)
                where[~profit] = "profit_after_costs"
                where[lucky] = "deflated_sharpe"
                for f in np.flatnonzero(profit & ~lucky):
                    kept = f"search/{plan['name']}/checks/{prints[idea['minutes']]}/{how}/{_key(_setting(idea, params), names[f], idea['grid'], idea['rule'])}.json"
                    if now() - started > max_minutes * 60 and not lake.store.get(kept):
                        where[f] = "not_checked_yet"
                        continue
                    # the mix's place in the plan is what the filter knows it by
                    try:
                        where[f] = _attack(plan, lake, idea, params, int(f), kept, tries) or ""
                    except BacktestError as e:      # one setting must not cost the day its report; it is tried again
                        print(f"could not check a {idea['template']} setting on {idea['market']}: {e}", flush=True)
                        where[f] = "could_not_check"
                    if not where[f]:
                        passed.append({"market": idea["market"], "minutes": idea["minutes"], "template": idea["template"],
                                       "params": params, "condition": names[f], "dsr": float(dsr[f]),
                                       **{k: float(values[k][f]) for k in SEVEN}})
                for step, count in zip(*np.unique(where.astype(str), return_counts=True)):
                    if step:
                        failed_at[str(step)] = failed_at.get(str(step), 0) + int(count)
                text = ", ".join(f"{k} {v}" for k, v in params.items())
                n = len(wanted)
                waiting.append(pa.table({"market": [idea["market"]] * n, "minutes": [idea["minutes"]] * n,
                                         "template": [idea["template"]] * n, "settings": [text] * n, "condition": names,
                                         **{k: values[k] for k in SEVEN}, "failed_at": where.tolist()}, schema=schema))
                if sum(t.num_rows for t in waiting) >= 200_000:      # a few large row groups, not one per setting
                    out.write_table(pa.concat_tables(waiting))
                    waiting.clear()
            if waiting:
                out.write_table(pa.concat_tables(waiting))
        table = path.read_bytes()
    return {"tries": tries, "settings_run": len(stored) * len(wanted), "luck_sharpe": luck,
            "failed_at": failed_at, "passed": passed, "every": table, "is_end": plan["is_end"]}


def as_text(r: dict, total: int) -> str:
    lines = ["# Daily edge search", "",
             f"- Settings run: {r['settings_run']:,} of {total:,} listed. Tries counted: {r['tries']:,}.",
             "- Best Sharpe that luck alone typically gives at this many tries: "
             + ", ".join(f"{name} {value:.2f}" for name, value in r["luck_sharpe"].items()) + ".",
             f"- In sample only, up to {r['is_end']}. Held back days were not used.",
             f"- **Passed every check: {len(r['passed'])}**", "", "Where the rest failed:", ""]
    lines += [f"- {k.replace('_', ' ')}: {r['failed_at'][k]:,}" for k in ORDER if k in r["failed_at"]]
    for p in r["passed"]:
        settings = ", ".join(f"{k} {v}" for k, v in p["params"].items())
        lines += ["", f"## {p['template'].replace('_', ' ')} on {p['market']}, {p['minutes']}m", "", settings, "",
                  f"Condition: {p['condition']}.", "",
                  f"Trades {p['total_trades']:.0f}, win rate {p['win_rate']:.1f}%, profit factor {p['profit_factor']:.2f}, "
                  f"Sharpe {p['sharpe']:.2f}, return {p['return_pct']:.2f}%, max drawdown {p['max_drawdown_pct']:.2f}%, "
                  f"trades a day {p['trades_per_day']:.2f}. Deflated Sharpe {p['dsr']:.3f}."]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="engine.search")
    ap.add_argument("action", choices=["run", "report", "count"])
    ap.add_argument("--plan", required=True)
    ap.add_argument("--max-minutes", type=float, default=660, help="for the run and the checks together")
    ap.add_argument("--workers", type=int, default=1)
    a = ap.parse_args(argv)
    with open(a.plan) as f:
        plan = json.load(f)
    if a.action == "count":
        print(f"{listed(plan):,} settings")
        return 0
    lake = Lake.from_env()
    started = time.monotonic()
    if a.action == "run":
        # running new settings stops early enough to leave time for the checks on survivors
        print(json.dumps(run(plan, lake, a.max_minutes * 0.8, a.workers)))
    r = report(plan, lake, a.max_minutes - (time.monotonic() - started) / 60)
    text = as_text(r, listed(plan))
    today = f"{datetime.now(timezone.utc):%Y-%m-%d}"
    lake.store.put(f"search/{plan['name']}/report-{today}.md", text.encode())
    lake.store.put(f"search/{plan['name']}/settings-{today}.parquet", r["every"])
    print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
