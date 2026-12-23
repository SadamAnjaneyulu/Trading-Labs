"""Known answer tests for intraday drawdown, the consistency rule and funded account payouts."""
from datetime import date

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.funded import (DD, PASS, SIZES, TIME, EvalRules, PayoutRules, compare_sizes, no_edge, pool_from_days, pool_from_trade_days,
                           simulate_attempts, simulate_evaluation, simulate_funded)
from engine.trades import parse_trades, parse_trades_report, trade_days

BASE = dict(size=50000.0, max_drawdown=2000.0, target=10**9, max_days=1)


def one_trade_pool(pnl, mae, mfe, days=1):
    return pool_from_trade_days([[(pnl, mae, mfe)]] * days, np.ones(days, dtype=bool))


def outcome(pool, **kw):
    out, _ = simulate_attempts(pool, EvalRules(**{**BASE, **kw}), 50, np.random.default_rng(0))
    return set(out.tolist())


def test_intraday_trailing_worst_vs_best_order():
    pool = one_trade_pool(500, -100, 2000)
    # worst: open high 52000 lifts the threshold to 50000 first, then the open low 49900 breaches it
    assert outcome(pool, drawdown_type="intraday", excursion_order="worst") == {DD}
    # best: the low is tested against 48000 first, so the day survives
    assert outcome(pool, drawdown_type="intraday", excursion_order="best") == {TIME}
    # end of day trailing ignores the open high
    assert outcome(pool, drawdown_type="eod", check_open_pnl=True) == {TIME}


def test_intraday_trailing_lock_caps_threshold():
    pool = one_trade_pool(500, -100, 2000)
    assert outcome(pool, drawdown_type="intraday", trailing_lock=49800.0) == {TIME}


def test_open_low_breach_only_when_checked():
    pool = one_trade_pool(100, -2500, 300)
    assert outcome(pool, drawdown_type="static", check_open_pnl=True) == {DD}
    assert outcome(pool, drawdown_type="static", check_open_pnl=False) == {TIME}


def test_daily_limit_on_open_loss():
    pool = pool_from_trade_days([[(-200, -1200, 0), (900, 0, 900)]], np.array([True]))
    r = EvalRules(**{**BASE, "daily_loss_limit": 1000.0, "daily_loss_mode": "cap", "check_open_pnl": True})
    rng = np.random.default_rng(0)
    from engine.funded import _State, _step_day
    s = _State.new(3, r)
    _step_day(s, np.arange(3), pool, r, rng, 1)
    assert s.bal.tolist() == [49000.0] * 3  # day stopped at -1000, the later winner is not taken
    assert outcome(pool, daily_loss_limit=1000.0, daily_loss_mode="fail", check_open_pnl=True) == {2}


def test_consistency_rule_delays_pass():
    pool = pool_from_days(np.full(10, 1000.0))
    base = {**BASE, "target": 3000.0, "max_days": 10}
    r0 = simulate_evaluation(pool, EvalRules(**base), 200)
    r40 = simulate_evaluation(pool, EvalRules(**base, consistency_pct=40), 200)
    r30 = simulate_evaluation(pool, EvalRules(**base, consistency_pct=30), 200)
    assert r0.median_days_to_pass == 3
    assert r40.median_days_to_pass == 3   # 1000 <= 40% of 3000
    assert r30.median_days_to_pass == 4   # needs total >= 3333, so day 4


def test_payout_schedule_exact():
    pool = pool_from_days(np.full(5, 500.0))
    r = PayoutRules(size=50000, max_drawdown=2000, drawdown_type="static", horizon_days=20, min_days_between=5,
                    buffer=1000, min_payout=500, profit_split=0.9)
    res = simulate_funded(pool, r, 200, cost_per_funded=1000)
    # day 5: 2500 profit - 1000 buffer = 1500; days 10, 15, 20: 2500 each
    assert res.prob_any_payout == 1 and res.mean_payouts == 4
    assert res.mean_trader_total == pytest.approx((1500 + 3 * 2500) * 0.9)
    assert res.median_days_to_first_payout == 5
    assert res.net_per_funded == pytest.approx(8100 - 1000)
    capped = simulate_funded(pool, PayoutRules(**{**r.__dict__, "max_payouts": 2, "close_after_max_payouts": True}), 200)
    assert capped.mean_trader_total == pytest.approx(4000 * 0.9) and capped.closed_after_max_payouts == 1


def test_payout_cap_and_breach():
    pool = pool_from_days(np.full(5, 500.0))
    r = PayoutRules(size=50000, max_drawdown=2000, drawdown_type="static", horizon_days=5, max_payout=300)
    assert simulate_funded(pool, r, 100).mean_trader_total == pytest.approx(5 * 300)
    losing = simulate_funded(pool_from_days(np.full(5, -500.0)), r, 100)
    assert losing.breached == 1 and losing.prob_any_payout == 0


def test_parser_reads_and_checks_excursions():
    tr = parse_trades("2025-01-02,100,-50,150\n2025-01-03,-80,-120,10")
    assert [(t.mae, t.mfe) for t in tr] == [(-50, 150), (-120, 10)]
    rep = parse_trades_report("2025-01-02,100,20,150\n2025-01-03,-80,-120,-90\n2025-01-06,5,-1,6")
    assert rep.rejected_lines == 2 and len(rep.trades) == 1  # MAE above 0, MFE below 0


def test_trade_days_merge_order_and_multiplier():
    a = parse_trades("2025-01-03 10:00,100,-10,120\n2025-01-06 09:00,-50,-60,5")
    b = parse_trades("2025-01-03 09:30,30,-5,40")
    days, traded = trade_days([(1, a), (2, b)], date(2025, 1, 3), date(2025, 1, 6))
    assert days[0] == [(60, -10, 80), (100, -10, 120)]   # 09:30 list b x2 first, then 10:00
    assert days[1] == [(-50, -60, 5)] and traded.tolist() == [True, True]  # weekend dropped


def test_api_trade_level_with_payouts():
    c = TestClient(app)
    rng = np.random.default_rng(1)
    lines = []
    d = date(2025, 1, 1)
    for i in range(300):
        d = date.fromordinal(d.toordinal() + 1)
        if d.weekday() < 5:
            p = float(rng.normal(60, 300))
            lines.append(f"{d.isoformat()} 10:00,{p:.2f},{min(0.0, p) - abs(rng.normal(0, 80)):.2f},{max(0.0, p) + abs(rng.normal(0, 80)):.2f}")
    body = {
        "lists": [{"name": "A", "trades_csv": "\n".join(lines)}],
        "rules": {"size": 50000, "target": 3000, "max_drawdown": 2500, "drawdown_type": "intraday", "max_days": 40,
                  "eval_fee": 150, "activation_fee": 100, "consistency_pct": 50},
        "payout": {"horizon_days": 60, "min_days_between": 5, "buffer": 500, "min_payout": 500, "profit_split": 0.9},
        "n_sims": 2000,
    }
    run = c.post("/funded/simulate", json=body).json()["runs"][0]
    assert run["used_trade_level"] and 0 <= run["pass_rate"] <= 1
    f = run["funded"]
    assert 0 <= f["prob_any_payout"] <= 1 and sum(f["payouts_hist"]) == 20000
    assert f["payout_reach"][0] == f["prob_any_payout"]
    assert f["payout_reach"] == [sum(f["payouts_hist"][k:]) / 20000 for k in range(1, 7)]
    assert 0 <= f["breached_before_payout"] <= f["breached"]
    assert f["breached_before_payout"] + f["prob_any_payout"] <= 1
    no_exc = {**body, "lists": [{"name": "B", "trades_csv": "2025-01-02,10\n" * 30}]}
    assert "MAE and MFE" in c.post("/funded/simulate", json=no_exc).json()["runs"][0]["error"]


def test_a_monthly_fee_is_charged_for_every_21_days_started():
    pool = pool_from_days(np.array([100.0]))
    rules = dict(size=50000.0, target=3000.0, max_drawdown=2000.0, eval_fee=50.0, activation_fee=10.0)
    # 30 days of 100 to pass: every attempt passes and lasts two months.
    r = simulate_evaluation(pool, EvalRules(**rules, monthly_fee=80.0), 100)
    assert r.pass_rate == 1 and r.cost_per_funded == pytest.approx(50 + 2 * 80 + 10)
    assert simulate_evaluation(pool, EvalRules(**rules), 100).cost_per_funded == pytest.approx(60)


def test_no_edge_keeps_the_swings_and_drops_the_average():
    pool = pool_from_days(np.array([300.0, -100.0, 0.0]), np.array([True, True, False]))
    flat = no_edge(pool)
    assert flat.day_pnl.tolist() == [200.0, -200.0, 0.0]
    trades = no_edge(pool_from_trade_days([[(300.0, -50.0, 320.0), (-100.0, -150.0, 10.0)], []], np.array([True, False])))
    assert trades.t_pnl[0].tolist() == [200.0, -200.0] and trades.day_pnl.tolist() == [0.0, 0.0]
    assert trades.t_mae[0].tolist() == [-50.0, -200.0] and trades.t_mfe[0].tolist() == [320.0, 10.0]


def test_sizes_are_compared_beside_the_same_size_with_no_edge():
    pool = pool_from_days(np.array([400.0, -200.0, 100.0]))
    rows = compare_sizes(pool, EvalRules(size=50000.0, target=3000.0, max_drawdown=2000.0, max_days=60), 2000, seed=3)
    assert [x["size"] for x in rows] == list(SIZES)
    as_entered = next(x for x in rows if x["size"] == 1)
    assert as_entered["pass_rate"] > as_entered["no_edge_pass_rate"] > 0
    assert rows[0]["timed_out"] > as_entered["timed_out"]          # a quarter of the size cannot get there in time


def test_the_api_compares_sizes_for_the_first_setup_only():
    csv = "\n".join(f"2024-01-{d:02d},{p}" for d, p in zip(range(1, 31), [300, -150, 80] * 10))
    body = {"lists": [{"name": "a", "trades_csv": csv}, {"name": "b", "trades_csv": csv}], "n_sims": 200,
            "rules": {"size": 50000, "target": 1000, "max_drawdown": 2000, "max_days": 40, "monthly_fee": 100}}
    runs = TestClient(app).post("/funded/simulate", json=body).json()["runs"]
    assert [bool(x.get("sizes")) for x in runs] == [True, False, False]
