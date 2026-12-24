"""Bulk backtests on GitHub Actions: many ideas and large grids split across parallel runners.

Three steps, each run as `python -m engine.bulk <step>` by .github/workflows/bulk-backtest.yml with the job
spec in the SPEC environment variable (JSON) and the lake settings in LAKE_ROOT and S3_*:

plan    checks the spec, counts every combination, estimates runner minutes and picks the shard count.
shard   runs its share of the combinations (every Nth one) on in sample bars only, with the same
        simulate() as a single backtest, so fills, costs, sessions and the intrabar rule are identical.
        Writes bulk/<run_id>/shard-<i>.json to the lake.
reduce  reads every shard, computes the deflated Sharpe with every combination of the job (plus
        prior_trials) as trials, applies the user's kill gates to the in sample metrics, then runs the
        further in sample checks (PBO, and the optional ones) on the survivors only.
        Writes bulk/<run_id>/result.json, which the web app reads and saves to the research ledger.

No step reads the sessions after is_end: a search that showed them for every survivor would use them up. One
version the user picks goes on to the gated tests (engine.checks), which open them only when it has passed the rest.
The gates are the user's own rule, applied exactly as given; nothing here ranks or picks a best.
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
from datetime import date

import numpy as np
import pyarrow.compute as pc

from .backtest import MIN_TRIAL_SD, SEVEN, BacktestError, Bars, Execution, expand_grid, simulate
from .lake import TIMEFRAMES, Lake, LakeError, parse_hours
from .metrics import compute_metrics, expected_max_sharpe, probabilistic_sharpe
from .research import evaluate_trade_lists, search_checks

MAX_IDEAS = 50
MAX_COMBOS_PER_IDEA = 20_000
MAX_COMBOS = 50_000
MAX_SHARDS = 20                      # GitHub Free runs up to 20 jobs at once
SHARD_WORK = 6e9                     # combinations x bars per shard, about 5 minutes of compute
WORK_PER_MINUTE = 1.2e9              # measured: 100 combinations x 195k bars in about 1 second
SETUP_MINUTES = 1.5                  # checkout, Python and dependencies per job
MAX_VALIDATE_PER_IDEA = 500
MAX_VALIDATE = 2_000
RUN_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
GATE_METRICS = set(SEVEN)


class SpecError(ValueError):
    pass


def _exec(d: dict) -> Execution:
    keys = {"point_value", "contracts", "cost_per_contract", "slippage_points", "intrabar", "capital", "days_per_year", "fee_pct"}
    need = keys - {"days_per_year", "fee_pct"}
    if not isinstance(d, dict) or need - set(d) or set(d) - keys:
        raise SpecError(f"execution needs {', '.join(sorted(need))} (days_per_year and fee_pct optional)")
    ex = Execution(**d)
    if ex.intrabar not in ("stop_first", "target_first", "skip"):
        raise SpecError("intrabar must be stop_first, target_first or skip")
    for k in ("point_value", "contracts", "capital"):
        if not getattr(ex, k) > 0:
            raise SpecError(f"{k} must be above 0")
    if ex.cost_per_contract < 0 or ex.slippage_points < 0 or not 0 <= ex.fee_pct <= 5 or ex.days_per_year not in (252, 365):
        raise SpecError("costs must be 0 or more and days_per_year 252 or 365")
    return ex


def load_spec(raw: str) -> dict:
    try:
        s = json.loads(raw)
    except json.JSONDecodeError as e:
        raise SpecError(f"spec is not valid JSON: {e}") from None
    if not isinstance(s, dict) or not RUN_ID.match(str(s.get("run_id", ""))):
        raise SpecError("run_id must be 1 to 64 letters, digits, - or _")
    try:
        s["is_end_date"] = date.fromisoformat(s["is_end"])
    except (KeyError, TypeError, ValueError):
        raise SpecError("is_end must be YYYY-MM-DD") from None
    ideas = s.get("ideas")
    if not isinstance(ideas, list) or not 1 <= len(ideas) <= MAX_IDEAS:
        raise SpecError(f"ideas must list 1 to {MAX_IDEAS} ideas")
    total = 0
    for k, idea in enumerate(ideas):
        if idea.get("timeframe") not in TIMEFRAMES:
            raise SpecError(f"idea {k + 1}: timeframe must be one of {', '.join(TIMEFRAMES)}")
        for f in ("market", "symbol", "template"):
            if not isinstance(idea.get(f), str) or not idea[f]:
                raise SpecError(f"idea {k + 1}: {f} is required")
        if idea.get("hours"):
            try:
                parse_hours(idea["hours"])
            except (LakeError, AttributeError) as e:
                raise SpecError(f"idea {k + 1}: {e}") from None
        idea["_ex"] = _exec(idea.get("execution"))
        try:
            idea["_combos"] = expand_grid(idea["template"], idea.get("params") or {}, MAX_COMBOS_PER_IDEA)
        except BacktestError as e:
            raise SpecError(f"idea {k + 1}: {e}") from None
        total += len(idea["_combos"])
    if total > MAX_COMBOS:
        raise SpecError(f"{total:,} combinations; the limit per bulk run is {MAX_COMBOS:,}")
    gates = s.get("gates")
    if not isinstance(gates, list):
        raise SpecError("gates must be a list (an empty list keeps every combination)")
    for g in gates:
        if g.get("metric") not in GATE_METRICS or g.get("op") not in (">=", "<=") or not isinstance(g.get("value"), (int, float)):
            raise SpecError(f"each gate needs metric ({', '.join(SEVEN)}), op (>= or <=) and a number value")
    if s.get("gate_rule") not in ("all", "any"):
        raise SpecError("gate_rule must be all (every gate must pass) or any (one gate is enough)")
    if not isinstance(s.get("prior_trials"), int) or s["prior_trials"] < 0:
        raise SpecError("prior_trials must be a whole number, 0 or more")
    mm = s.get("max_minutes")
    if not isinstance(mm, (int, float)) or not 1 <= mm <= 2000:
        raise SpecError("max_minutes (runner minutes this run may use) must be 1 to 2000")
    s["_total"] = total
    return s


def _bars(lake: Lake, idea: dict, is_end: date | None) -> Bars:
    s, e = idea.get("start"), idea.get("end")
    t = lake.resample_bars(idea["market"], idea["symbol"], idea["timeframe"], idea["resample_minutes"], s, e, idea.get("hours")) \
        if idea.get("resample_minutes") else lake.read_bars(idea["market"], idea["symbol"], idea["timeframe"], s, e, hours=idea.get("hours"))
    if is_end is not None:                              # in sample sessions only
        t = t.filter(pc.less_equal(t["session_date"], is_end))
    return Bars.from_table(t)


def _combos(spec: dict) -> list[tuple[int, int, dict]]:
    """(global index, idea index, params) for every combination, in a fixed order."""
    out, g = [], 0
    for k, idea in enumerate(spec["ideas"]):
        for p in idea["_combos"]:
            out.append((g, k, p))
            g += 1
    return out


def plan(spec: dict, lake: Lake) -> dict:
    work = []
    for idea in spec["ideas"]:
        b = _bars(lake, idea, spec["is_end_date"])
        work.append(len(idea["_combos"]) * b.n)
    total_work = float(sum(work))
    shards = int(min(MAX_SHARDS, max(1, math.ceil(total_work / SHARD_WORK))))
    compute = total_work / WORK_PER_MINUTE
    minutes = shards * SETUP_MINUTES + compute + 2 * SETUP_MINUTES      # plus the plan and reduce jobs
    if total_work / shards > SHARD_WORK * 6:
        raise SpecError("Too much work even across 20 runners. Narrow the dates, resample or split the run.")
    if minutes > spec["max_minutes"]:
        raise SpecError(f"Estimated {minutes:.0f} runner minutes is above your max_minutes of {spec['max_minutes']}.")
    return {"shards": shards, "combinations": spec["_total"], "estimated_minutes": round(minutes, 1)}


def run_shard(spec: dict, lake: Lake, shard: int, of: int) -> dict:
    mine = [c for c in _combos(spec) if c[0] % of == shard]
    rows, cache_bars, caches = [], {}, {}
    for g, k, p in mine:
        idea = spec["ideas"][k]
        if k not in cache_bars:
            b = _bars(lake, idea, spec["is_end_date"])
            cache_bars[k] = (b, *b.session_bounds())
            caches[k] = {}
        b, first, last = cache_bars[k]
        ex = idea["_ex"]
        tr, _, amb = simulate(idea["template"], p, b, ex, first, last, caches[k])
        m = compute_metrics([t for t, _ in tr], ex.capital, ex.days_per_year,
                            window=(b.session_date[0], b.session_date[-1])) if tr else None
        d = m.to_dict() if m else None
        rows.append({"i": g, "idea": k, "params": p, "ambiguous_bars": amb,
                     "in_sample": {x: (d[x] if d else (0 if x == "total_trades" else None)) for x in SEVEN}
                     | {"net_pnl": d["net_pnl"] if d else 0.0, "profit_factor_infinite": bool(d and d["profit_factor_infinite"])},
                     "_stats": None if d is None else {"days": d["days"], "skew": d["skew"], "kurtosis": d["kurtosis"]}})
    return {"shard": shard, "of": of, "rows": rows}


def _passes(row: dict, gates: list, rule: str) -> bool:
    if not gates:
        return True
    ok = []
    for g in gates:
        v = row["in_sample"].get(g["metric"])
        if g["metric"] == "profit_factor" and row["in_sample"].get("profit_factor_infinite"):
            v = math.inf
        ok.append(v is not None and (v >= g["value"] if g["op"] == ">=" else v <= g["value"]))
    return all(ok) if rule == "all" else any(ok)


def reduce(spec: dict, lake: Lake, shards: list[dict], with_validation: bool = True) -> dict:
    rows = sorted((r for s in shards for r in s["rows"]), key=lambda r: r["i"])
    if len(rows) != spec["_total"]:
        raise SpecError(f"Expected {spec['_total']} combinations from the shards, got {len(rows)}")
    n_trials = spec["_total"] + spec["prior_trials"]
    by_ppy: dict[int, list[float]] = {}
    for r in rows:
        ppy = spec["ideas"][r["idea"]]["_ex"].days_per_year
        sh = r["in_sample"]["sharpe"]
        if sh is not None and math.isfinite(sh):
            by_ppy.setdefault(ppy, []).append(sh)
    sd_annual = {ppy: max(MIN_TRIAL_SD, float(np.std(v, ddof=1))) for ppy, v in by_ppy.items() if len(v) >= 2}
    sr_star = {ppy: expected_max_sharpe(n_trials, sd / math.sqrt(ppy)) for ppy, sd in sd_annual.items()}
    survivors: dict[int, list[dict]] = {}
    for r in rows:
        st = r.pop("_stats")
        ppy = spec["ideas"][r["idea"]]["_ex"].days_per_year
        sh, star = r["in_sample"]["sharpe"], sr_star.get(ppy)
        r["dsr"] = None
        if st and sh is not None and star is not None:
            v = probabilistic_sharpe(sh / math.sqrt(ppy), star, st["days"], st["skew"], st["kurtosis"])
            r["dsr"] = None if math.isnan(v) else v
        r["survived"] = _passes(r, spec["gates"], spec["gate_rule"])
        if r["survived"]:
            survivors.setdefault(r["idea"], []).append(r)

    n_surv = sum(len(v) for v in survivors.values())
    validation = []
    v_spec = spec.get("validate") or {}
    for k, surv in survivors.items():
        idea = spec["ideas"][k]
        head = {"idea": k, "name": idea.get("name") or f"{idea['template']} on {idea['symbol']} {idea['timeframe']}",
                "survivors": len(surv)}
        if not with_validation:
            continue
        if len(surv) > MAX_VALIDATE_PER_IDEA or n_surv > MAX_VALIDATE:
            validation.append(head | {"skipped": f"{len(surv)} survivors here and {n_surv} in all; these checks run on up to "
                                                  f"{MAX_VALIDATE_PER_IDEA} per idea and {MAX_VALIDATE} in all. Tighten the gates."})
            continue
        b = _bars(lake, idea, spec["is_end_date"])
        first, last = b.session_bounds()
        ex, cache = idea["_ex"], {}
        # PBO and walk forward judge how a version gets picked, so they need every version searched. The
        # survivors were picked on this same window: measured on them alone, both would look too good.
        versions = idea["_combos"] if len(idea["_combos"]) <= MAX_VALIDATE else [r["params"] for r in surv]
        lists, amb_of = [], {}
        for p in versions:
            tr, _, a = simulate(idea["template"], p, b, ex, first, last, cache)
            lists.append([t for t, _ in tr])
            amb_of[json.dumps(p, sort_keys=True)] = a
        at = {json.dumps(p, sort_keys=True): i for i, p in enumerate(versions)}
        keys = [json.dumps(r["params"], sort_keys=True) for r in surv]
        try:
            ev = evaluate_trade_lists([r["params"] for r in surv], [lists[at[x]] for x in keys], [amb_of[x] for x in keys],
                                      b, ex, spec["is_end_date"], extra_costs=v_spec.get("extra_costs") or [],
                                      monte_carlo_runs=int(v_spec.get("monte_carlo_runs") or 0),
                                      regime_lookback=v_spec.get("regime_lookback"),
                                      prior_trials=n_trials - len(surv),
                                      # survivors are a selected subset: use the spread of every tested combination
                                      trial_sharpe_sd_annual=sd_annual.get(ex.days_per_year), held_back=False,
                                      search_wide=False)
            if len(versions) == len(idea["_combos"]):
                ev.update(search_checks(lists, versions, list(b.session_date), ex, v_spec.get("walk_forward")))
            else:
                ev["pbo"] = {"skipped": f"this idea has {len(idea['_combos']):,} versions; overfitting and walk forward "
                                        f"checks run on all of them or not at all, up to {MAX_VALIDATE:,}"}
        except (BacktestError, ValueError) as e:
            validation.append(head | {"skipped": str(e)})
            continue
        validation.append(head | {"series": f"{idea['market']}/{idea['symbol']}/{idea['timeframe']}"
                                            + (f"@{idea['resample_minutes']}m" if idea.get("resample_minutes") else ""),
                                  **ev})
    return {
        "run_id": spec["run_id"], "is_end": spec["is_end"], "combinations": spec["_total"],
        "prior_trials": spec["prior_trials"], "n_trials": n_trials, "gates": spec["gates"], "gate_rule": spec["gate_rule"],
        "survivors": n_surv,
        "ideas": [{"name": i.get("name"), "market": i["market"], "symbol": i["symbol"], "timeframe": i["timeframe"],
                   "template": i["template"], "combinations": len(i["_combos"]), "execution": i["_ex"].to_dict(),
                   # what the gated tests need to judge a version picked from this search
                   "trial_sharpe_sd_annual": sd_annual.get(i["_ex"].days_per_year)}
                  for i in spec["ideas"]],
        "rows": rows, "validation": validation,
    }


def _clean(x):
    """JSON safe: non finite floats become None."""
    if isinstance(x, float):
        return x if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if isinstance(x, date):
        return x.isoformat()
    return x


def _key(spec: dict, name: str) -> str:
    return f"bulk/{spec['run_id']}/{name}"


def main(argv: list[str]) -> int:
    step = argv[1] if len(argv) > 1 else ""
    raw = json.loads(os.environ["SPEC"])
    if isinstance(raw, dict) and raw.get("kind") in ("universe", "stock_exam") and step in ("plan", "shard", "reduce"):
        from . import stock_exam, universe
        if not RUN_ID.match(str(raw.get("run_id", ""))):
            raise SpecError("run_id must be 1 to 64 letters, digits, - or _")
        try:
            lake = Lake.from_env()
            if raw["kind"] == "stock_exam":
                spec, *steps = stock_exam.job(raw["run_id"], lake)
                universe.run_step(step, spec, lake, dict(os.environ), *steps)
            else:
                universe.step(step, raw, lake, dict(os.environ))
        except universe.UniverseError as e:
            raise SpecError(str(e)) from None
        return 0
    spec = load_spec(os.environ["SPEC"])
    lake = Lake.from_env()
    if step == "plan":
        p = plan(spec, lake)
        out = os.environ.get("GITHUB_OUTPUT")
        if out:
            with open(out, "a") as f:
                f.write(f"shards={json.dumps(list(range(p['shards'])))}\nof={p['shards']}\n")
        lake.store.put(_key(spec, "plan.json"), json.dumps(p).encode())
        print(json.dumps(p))
    elif step == "shard":
        i, of = int(os.environ["SHARD"]), int(os.environ["OF"])
        r = run_shard(spec, lake, i, of)
        lake.store.put(_key(spec, f"shard-{i}.json"), json.dumps(_clean(r), allow_nan=False).encode())
        print(f"shard {i} of {of}: {len(r['rows'])} combinations")
    elif step == "reduce":
        of = int(os.environ["OF"])
        shards = []
        for i in range(of):
            raw = lake.store.get(_key(spec, f"shard-{i}.json"))
            if raw is None:
                raise SpecError(f"shard {i} wrote no result")
            shards.append(json.loads(raw))
        r = reduce(spec, lake, shards)
        lake.store.put(_key(spec, "result.json"), json.dumps(_clean(r), allow_nan=False).encode())
        for i in range(of):
            lake.store.delete(_key(spec, f"shard-{i}.json"))
        print(f"{r['combinations']} combinations, {r['survivors']} survived the gates")
    else:
        print("usage: python -m engine.bulk plan|shard|reduce", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except SpecError as e:
        print(f"::error::{e}")
        sys.exit(1)
