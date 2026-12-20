"""Validation of AI written code over a parameter grid (research.validate_code_sets)."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine.backtest import BacktestError, Bars, Execution
from engine.research import code_trades, validate_code_sets

EX = Execution(point_value=2, contracts=1, cost_per_contract=1, slippage_points=0.25, intrabar="stop_first", capital=10000)


def bars(days=80, per_day=4):
    ts, sess, dates, c = [], [], [], []
    d0 = date(2025, 1, 1)
    rng = np.random.default_rng(1)
    p = 100.0
    for k in range(days):
        d = d0 + timedelta(days=k)
        dates.append(d)
        for j in range(per_day):
            t = datetime(d.year, d.month, d.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=5 * j)
            ts.append(int(t.timestamp() * 1_000_000))
            sess.append(k)
            p += rng.normal()
            c.append(p)
    a = np.array(c)
    return Bars(np.array(ts, dtype=np.int64), np.array(sess, dtype=np.int32), dates, a, a + 1, a - 1, a)


def trades_csv(b, step, scale):
    rows = []
    for k in range(0, len(b.session_date), step):
        d = b.session_date[k]
        rows.append(f"{d.isoformat()}T14:40:00+00:00,{scale * (1 if k % 3 else -1)}")
    return "\n".join(rows)


def test_trade_day_is_the_session_of_the_exit_bar():
    b = bars(days=3)
    tr = code_trades("2025-01-02T14:41:00Z,5\n2025-01-01T23:59:00+00:00,-1", b)
    assert [(t.day, t.pnl) for t in tr] == [(date(2025, 1, 1), -1.0), (date(2025, 1, 2), 5.0)]


@pytest.mark.parametrize("text", ["2024-12-31T00:00:00Z,1", "nonsense,1", "2025-01-02T14:41:00Z,nan"])
def test_bad_trade_lines_are_refused(text):
    with pytest.raises(BacktestError):
        code_trades(text, bars(days=3))


def test_grid_gets_the_full_validation():
    b = bars()
    combos = [{"step": s, "scale": sc} for s in (1, 2) for sc in (10, 20)]
    csvs = [trades_csv(b, c["step"], c["scale"]) for c in combos]
    r = validate_code_sets(combos, csvs, b, EX, date(2025, 2, 20), extra_costs=[1.0], monte_carlo_runs=10,
                           walk_forward={"folds": 2, "mode": "rolling", "select_by": "sharpe"}, pbo_blocks=4)
    assert r["template"] == "ai_code" and r["combinations"] == 4
    assert r["deflated_sharpe"]["n_trials"] == 4
    assert [row["params"] for row in r["rows"]] == combos
    assert all(row["ambiguous_bars"] is None for row in r["rows"])
    assert "pbo" in r and "walk_forward" in r
    assert r["rows"][0]["in_sample"]["total_trades"] + r["rows"][0]["out_of_sample"]["total_trades"] == 80


def test_one_trade_list_per_combination():
    b = bars()
    with pytest.raises(BacktestError):
        validate_code_sets([{"a": 1}, {"a": 2}], ["2025-01-02T14:41:00Z,1"], b, EX, date(2025, 2, 20))


def test_discovery_grid_has_seven_metrics_per_combination():
    from engine.research import score_code_sets
    b = bars()
    combos = [{"step": 1}, {"step": 2}]
    r = score_code_sets(combos, [trades_csv(b, 1, 10), trades_csv(b, 2, 10)], b, EX)
    assert [x["params"] for x in r["rows"]] == combos
    assert r["rows"][0]["metrics"]["total_trades"] == 80 and r["rows"][1]["metrics"]["total_trades"] == 40
    assert r["template"] == "ai_code" and r["trades"] is None


def test_api_code_grid_needs_is_end_for_validation_extras():
    pytest.importorskip("fastapi")
    pytest.importorskip("duckdb")
    from fastapi.testclient import TestClient
    from engine.api import app
    r = TestClient(app).post("/research/code-grid", json={
        "market": "x", "symbol": "y", "timeframe": "1m", "combos": [{"a": 1}], "trades_csv": ["2025-01-02T00:00:00Z,1"],
        "execution": {"point_value": 2, "contracts": 1, "cost_per_contract": 1, "slippage_points": 0, "intrabar": "skip", "capital": 1000},
        "extra_costs": [1]})
    assert r.status_code == 422


def test_prior_trials_widen_the_deflated_sharpe():
    b = bars()
    combos = [{"step": s, "scale": sc} for s in (1, 2) for sc in (10, 20)]
    csvs = [trades_csv(b, c["step"], c["scale"]) for c in combos]
    a = validate_code_sets(combos, csvs, b, EX, date(2025, 2, 20), pbo_blocks=4)
    z = validate_code_sets(combos, csvs, b, EX, date(2025, 2, 20), pbo_blocks=4, prior_trials=96)
    assert a["deflated_sharpe"]["n_trials"] == 4 and z["deflated_sharpe"]["n_trials"] == 100
    na, nz = a["deflated_sharpe"]["null_best_sharpe_annual"], z["deflated_sharpe"]["null_best_sharpe_annual"]
    assert na is not None and nz > na
