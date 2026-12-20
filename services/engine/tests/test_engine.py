import math

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.funded import EvalRules, simulate_evaluation
from engine.metrics import compute_metrics, expected_max_sharpe
from engine.trades import parse_trades

R = dict(size=50000, target=1000, max_drawdown=2000, max_days=21, eval_fee=100, activation_fee=50)


def test_metrics_hand_checked():
    tr = parse_trades("date,pnl\n2025-01-02,100\n2025-01-03,-50\n2025-01-06,200\n2025-01-06 15:00,-30")
    m = compute_metrics(tr, 10000)
    assert m.total_trades == 4
    assert m.profit_factor == pytest.approx(300 / 80)
    assert m.return_pct == pytest.approx(2.2)
    assert m.days == 3  # Thu, Fri, Mon
    assert m.max_drawdown_pct == pytest.approx(50 / 10100 * 100)
    assert m.win_rate == 50


def test_expected_max_sharpe_grows_with_trials():
    assert expected_max_sharpe(1, 0.1) == 0
    assert expected_max_sharpe(1000, 1.0) == pytest.approx(3.25, abs=0.02)


def test_always_up_passes_on_day_10():
    r = simulate_evaluation(np.full(30, 100.0), EvalRules(**R), 1000)
    assert r.pass_rate == 1 and r.median_days_to_pass == 10
    assert r.evals_per_funded == 1 and r.cost_per_funded == 150


def test_always_down_fails_drawdown():
    r = simulate_evaluation(np.full(30, -300.0), EvalRules(**R), 1000)
    assert r.pass_rate == 0 and r.fail_drawdown == 1 and r.cost_per_funded is None


def test_gamblers_ruin_static():
    # +-500 coin flip, static DD 2000, target 1000, no time cap: P(pass) = 2000/3000
    rules = EvalRules(**{**R, "max_days": None, "drawdown_type": "static"})
    r = simulate_evaluation(np.array([500.0, -500.0]), rules, 50000, seed=3)
    assert r.pass_rate == pytest.approx(2 / 3, abs=0.01)
    assert r.evals_per_funded == pytest.approx(1.5, abs=0.05)


def test_daily_limit_fail_mode():
    rules = EvalRules(**{**R, "daily_loss_limit": 400, "daily_loss_mode": "fail"})
    r = simulate_evaluation(np.array([500.0, -500.0]), rules, 50000, seed=5)
    assert r.pass_rate == pytest.approx(0.25, abs=0.01)


def test_eod_trailing_lock():
    # +1000 then -2200 drawn as one block: unlocked threshold would rise to 49000 and 48800 breaches it;
    # locked at 48500 it survives and times out instead.
    days = np.array([1000.0, -2200.0])
    base = {**R, "target": 10**9, "max_days": 2}
    unlocked = simulate_evaluation(days, EvalRules(**base), 200, block=2, seed=0)
    locked = simulate_evaluation(days, EvalRules(**base, trailing_lock=48500), 200, block=2, seed=0)
    assert locked.fail_drawdown < unlocked.fail_drawdown
    assert locked.fail_drawdown + locked.timed_out == 1


def test_api_roundtrip():
    c = TestClient(app)
    assert c.get("/health").json()["ok"]
    csv = "\n".join(f"2025-{m:02d}-{d:02d},{100 if (m + d) % 3 else -150}" for m in range(1, 7) for d in range(1, 28))
    res = c.post("/metrics", json={"trades_csv": csv, "capital": 50000}).json()
    assert res["total_trades"] > 100
    body = {"lists": [{"name": "A", "contracts": 1, "trades_csv": csv}, {"name": "B", "contracts": 2, "trades_csv": csv}],
            "rules": {"size": 50000, "target": 3000, "max_drawdown": 2500, "max_days": 30}, "n_sims": 2000}
    out = c.post("/funded/simulate", json=body).json()["runs"]
    assert [r["name"] for r in out] == ["All lists on one account", "A alone", "B alone"]
    assert all(0 <= r["pass_rate"] <= 1 for r in out)


def test_api_validation_endpoints():
    c = TestClient(app)
    rng = np.random.default_rng(0)
    rows = rng.normal(0, 0.01, size=(320, 6)).tolist()
    assert 0 <= c.post("/validate/pbo", json={"returns": rows, "n_blocks": 8}).json()["pbo"] <= 1
    assert 0 < c.post("/validate/reality-check", json={"returns": rows, "n_boot": 200}).json()["p_value"] <= 1
    bad = c.post("/validate/pbo", json={"returns": [[1, 2]] * 9 + [[1]]})
    assert bad.status_code == 422
    wf = c.post("/validate/walk-forward", json={"folds": [{"is_return": 0.1, "is_days": 252, "oos_return": 0.05, "oos_days": 126}]}).json()
    assert wf["wfe"] == pytest.approx(1.0)
