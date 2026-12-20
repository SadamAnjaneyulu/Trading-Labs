"""Golden results and a noise check for the template engine.

Golden: a fixed, seeded bar set and a fixed grid must give exactly the stored metrics. Any change to
the engine that moves a number fails here, so a change in results is always a deliberate one: rerun
with UPDATE_GOLDEN=1, read the diff of fixtures/golden/orb_grid.json and commit it with the reason.

Noise: on random walk bars a grid must not look like an edge after deflation. Five seeds are run and
at most one may show any combination with a deflated Sharpe probability of 0.95 or more (a correct
deflated Sharpe gives each seed about a 5% chance).
"""
import json
import math
import os
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pyarrow as pa
import pytest

from engine.backtest import Bars, Execution, run_backtest
from engine.lake import BARS_SCHEMA
from engine.research import validate_grid

GOLDEN = Path(__file__).parent / "fixtures" / "golden" / "orb_grid.json"
EX = Execution(point_value=2, contracts=1, cost_per_contract=1.88, slippage_points=0.25, intrabar="stop_first", capital=50_000)
GRID = {"range_bars": [3, 6, 12], "direction": "both", "stop_type": "range", "stop_value": 0,
        "target_type": "r", "target_value": [1, 2], "intraday": True}


def random_walk(seed: int, sessions: int = 120, per: int = 60) -> Bars:
    rng = np.random.default_rng(seed)
    ts, sd, o, h, l, c = [], [], [], [], [], []
    px, day = 20_000.0, date(2024, 1, 1)
    for _ in range(sessions):
        day += timedelta(days=1 if day.weekday() < 4 else 3)
        px += rng.normal(0, 20)
        for i in range(per):
            op = px
            cl = op + rng.normal(0, 4)
            ts.append(datetime(day.year, day.month, day.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=i))
            sd.append(day)
            o.append(op); c.append(cl)
            h.append(max(op, cl) + abs(rng.normal(0, 1.5)))
            l.append(min(op, cl) - abs(rng.normal(0, 1.5)))
            px = cl
    t = pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                  "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)
    return Bars.from_table(t)


def _rounded(x):
    if isinstance(x, float):
        return None if math.isnan(x) else round(x, 6)
    if isinstance(x, dict):
        return {k: _rounded(v) for k, v in sorted(x.items())}
    if isinstance(x, list):
        return [_rounded(v) for v in x]
    return x


def test_golden_orb_grid():
    r = run_backtest("opening_range_breakout", GRID, random_walk(42), EX)
    got = _rounded([{"params": row["params"], "metrics": row["metrics"], "exit_reasons": row["exit_reasons"]} for row in r["rows"]])
    if os.environ.get("UPDATE_GOLDEN") or not GOLDEN.exists():
        GOLDEN.parent.mkdir(parents=True, exist_ok=True)
        GOLDEN.write_text(json.dumps(got, indent=1, sort_keys=True) + "\n")
        if not os.environ.get("UPDATE_GOLDEN"):
            pytest.fail("No golden file yet; wrote it. Commit fixtures/golden/orb_grid.json:\n" + json.dumps(got, sort_keys=True))
    assert got == json.loads(GOLDEN.read_text())


def _dsr_values(x):
    if isinstance(x, dict):
        for k, v in x.items():
            if k == "dsr" and isinstance(v, (int, float)) and not math.isnan(v):
                yield float(v)
            else:
                yield from _dsr_values(v)
    elif isinstance(x, list):
        for v in x:
            yield from _dsr_values(v)


def test_noise_does_not_pass_the_deflated_sharpe():
    hits = 0
    for seed in range(5):
        b = random_walk(seed)
        is_end = sorted(set(b.session_date))[80]
        out = validate_grid("opening_range_breakout", GRID, b, EX, is_end, pbo_blocks=8)
        vals = list(_dsr_values(out))
        assert vals, "validation returned no deflated Sharpe"
        hits += max(vals) >= 0.95
    assert hits <= 1, f"{hits} of 5 random walk seeds looked like an edge after deflation"
