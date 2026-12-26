"""Run a list of rule tests on GitHub Actions, where the whole lake can be read: option buys and index templates.

  python -m engine.idea_runs SPEC.json OUTPUT.json [--run-id ID]

SPEC is {"jobs": [...]}, each job one of
  {"name": ..., "kind": "option_orb", "rule": {settings of option_orb.Rule}}
  {"name": ..., "kind": "index", "market": "nse", "symbol": "NIFTY", "minutes": 15, "template": ..., "params": {...},
   "execution": {...}, "held_back_from": "2024-11-18", "read_held_back": false}
With --run-id the result is also written to the lake at idea_runs/<id>/result.json, for the web app to read.
Days on and after held_back_from are not read unless read_held_back is true.
"""
from __future__ import annotations

import argparse
import json
import math
import re
from datetime import date, timedelta

from . import option_orb
from .backtest import Bars, Execution, run_backtest
from .lake import Lake
from .metrics import compute_metrics
from .trades import Trade

RUN_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
HOURS = option_orb.HOURS
SEVEN = option_orb.SEVEN


def _clean(x):
    if isinstance(x, float):
        return x if math.isfinite(x) else None
    if isinstance(x, dict):
        return {k: _clean(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_clean(v) for v in x]
    return x


def _seven(trades: list[dict], capital: float, first: date, last: date) -> dict:
    t = [Trade(date.fromisoformat(x["session"]), x["exit_ts"], x["pnl"], idx=i) for i, x in enumerate(trades)]
    m = compute_metrics(t, capital, 252, window=(first, last)) if t else None
    md = m.to_dict() if m else None
    return {k: (md[k] if md else (0 if k == "total_trades" else None)) for k in SEVEN} | ({"net_pnl": md["net_pnl"]} if md else {})


def index_job(lake: Lake, job: dict) -> dict:
    """One version of a template on index bars, built on and held back days scored apart."""
    cut = date.fromisoformat(job["held_back_from"])
    end = None if job.get("read_held_back") else (cut - timedelta(days=1)).isoformat() + "T23:59:00+00:00"
    t = lake.resample_bars(job["market"], job["symbol"], "1m", int(job["minutes"]), job.get("start"), end, HOURS)
    b = Bars.from_table(t)
    e = dict(job["execution"])
    e.setdefault("contracts", 1)
    e.setdefault("intrabar", "stop_first")
    e.setdefault("capital", e["point_value"] * e["contracts"] * float(b.c[0]))      # the desk's default: one contract's value
    ex = Execution(**e)
    r = run_backtest(job["template"], job["params"], b, ex)
    trades = r["trades"] or []
    built = [x for x in trades if date.fromisoformat(x["session"]) < cut]
    held = [x for x in trades if date.fromisoformat(x["session"]) >= cut]
    days = b.session_date
    built_days = [d for d in days if d < cut]
    held_days = [d for d in days if d >= cut]
    out = {
        "template": job["template"], "params": job["params"], "execution": ex.to_dict(), "bars": f"{job['minutes']}m built from 1m",
        "built_on": {"first": built_days[0].isoformat(), "last": built_days[-1].isoformat(), "sessions": len(built_days),
                     "metrics": _seven(built, ex.capital, built_days[0], built_days[-1]), "exit_reasons": _reasons(built)} if built_days else None,
        "held_back": {"first": held_days[0].isoformat(), "last": held_days[-1].isoformat(), "sessions": len(held_days),
                      "metrics": _seven(held, ex.capital, held_days[0], held_days[-1]), "exit_reasons": _reasons(held)}
        if job.get("read_held_back") and held_days else {"read": False},
    }
    return out


def _reasons(trades: list[dict]) -> dict:
    out: dict = {}
    for x in trades:
        out[x.get("reason", "?")] = out.get(x.get("reason", "?"), 0) + 1
    return out


def run(lake: Lake, spec: dict) -> dict:
    results = []
    for job in spec["jobs"]:
        try:
            if job["kind"] == "option_orb":
                r = option_orb.from_lake(lake, option_orb.Rule(**job["rule"]))
                for part in ("built_on", "held_back"):
                    if isinstance(r.get(part), dict) and "trades" in r[part]:
                        r[part]["trades"] = r[part]["trades"][:2000]
            elif job["kind"] == "index":
                r = index_job(lake, job)
            else:
                raise ValueError(f"unknown kind {job['kind']}")
            results.append({"name": job.get("name"), "kind": job["kind"], "ok": True} | r)
        except Exception as e:  # one failed job must not hide the others
            results.append({"name": job.get("name"), "kind": job.get("kind"), "ok": False, "error": f"{type(e).__name__}: {e}"})
        print(json.dumps(_summary(results[-1])), flush=True)
    return {"jobs": results}


def _summary(r: dict) -> dict:
    """The log line for one job: the seven metrics of each part, no trade list."""
    if not r.get("ok"):
        return r
    keep = lambda p: {k: v for k, v in p.items() if k != "trades"} if isinstance(p, dict) else p
    return {"name": r["name"], "built_on": keep(r.get("built_on")), "held_back": keep(r.get("held_back"))}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("spec")
    ap.add_argument("output")
    ap.add_argument("--run-id")
    a = ap.parse_args()
    with open(a.spec) as fh:
        spec = json.load(fh)
    lake = Lake.from_env()
    out = _clean(run(lake, spec))
    with open(a.output, "w") as fh:
        json.dump(out, fh, allow_nan=False)
    if a.run_id:
        if not RUN_ID.match(a.run_id):
            raise SystemExit("bad run id")
        lake.store.put(f"idea_runs/{a.run_id}/result.json", json.dumps(out).encode())


if __name__ == "__main__":
    main()
