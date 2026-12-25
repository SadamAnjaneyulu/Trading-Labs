"""Known answers for the firm rules: two phases, contract limits, starting mid-evaluation, payout gates."""
from datetime import date, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.funded import (PASS, TIME, DD, DLL, EvalRules, PayoutRules, Start, pool_from_days, pool_from_trade_days,
                           simulate_attempts, simulate_funded)

BASE = dict(size=50000.0, max_drawdown=2000.0, target=3000.0)


def run(day, start=None, pool=None, **kw):
    pool = pool if pool is not None else pool_from_days(np.full(5, float(day)))
    out, used = simulate_attempts(pool, EvalRules(**{**BASE, **kw}), 20, np.random.default_rng(0), start=start)
    assert len(set(out.tolist())) == 1 and len(set(used.tolist())) == 1
    return int(out[0]), int(used[0])


def test_contract_limit_shrinks_the_day():
    # the lists ask for 4 minis, the firm allows 2, so +1000 counts as +500
    assert run(1000, size_tiers=[(0, 2, None)], request_minis=4) == (PASS, 6)
    assert run(1000, size_tiers=[(0, 2, None)], request_minis=1) == (PASS, 3)
    assert run(1000, size_tiers=[(0, 2, None)]) == (PASS, 3)          # size of the lists unknown: not scaled


def test_contracts_grow_with_profit():
    # 500, 1000, then full size: 2000, 3000
    assert run(1000, size_tiers=[(0, 2, None), (1000, 4, None)], request_minis=4) == (PASS, 4)


def test_scaling_applies_to_trade_level_days_too():
    pool = pool_from_trade_days([[(1000, -100, 1200)]] * 5, np.ones(5, dtype=bool))
    assert run(0, pool=pool, size_tiers=[(0, 2, None)], request_minis=4, check_open_pnl=True) == (PASS, 6)


def test_tier_daily_limit():
    # -1000 days stopped at -300 each: the 2000 drawdown is hit on day 7 (-2100), not day 2
    assert run(-1000, size_tiers=[(0, 2, 300.0)]) == (DD, 7)
    assert run(-1000) == (DD, 2)


def test_second_phase_starts_a_fresh_account():
    assert run(500, target=1000.0, phase2_target=500.0) == (PASS, 3)
    assert run(500, target=1000.0, phase2_target=500.0, max_days=2) == (TIME, 2)
    # phase 2 needs its own minimum days
    assert run(500, target=1000.0, phase2_target=500.0, min_days=2) == (PASS, 4)


def test_start_from_where_the_account_stands():
    at = Start(balance=52000.0, threshold=50000.0)
    assert run(500, start=at) == (PASS, 2)
    assert run(500, start=Start(balance=52000.0, threshold=50000.0, used_days=5), max_days=6) == (TIME, 6)
    assert run(-1000, start=at) == (DD, 2)
    with pytest.raises(ValueError):
        run(500, start=Start(balance=49000.0, threshold=49000.0))


def paid(day, **kw):
    r = PayoutRules(**{**dict(size=50000.0, max_drawdown=2000.0, horizon_days=kw.pop("horizon", 3)), **kw})
    return simulate_funded(pool_from_days(np.full(5, float(day))), r, 10, seed=0)


def test_winning_days_gate():
    assert paid(100, min_winning_days=3, winning_day_min=200).prob_any_payout == 0
    res = paid(300, min_winning_days=3, winning_day_min=200)
    assert (res.prob_any_payout, res.mean_days_to_first_payout, res.mean_trader_total) == (1.0, 3.0, 900.0)


def test_cycle_profit_gate_fraction_and_multiple():
    assert paid(100, min_cycle_profit=500).prob_any_payout == 0
    assert paid(1000, horizon=2, min_days_between=2, payout_fraction=0.5).mean_trader_total == 1000.0
    # all 2000 would leave the balance on the threshold, so one cent stays
    assert paid(1000, horizon=2, min_days_between=2).mean_trader_total == pytest.approx(1999.99)
    assert paid(1000, horizon=1, cycle_multiple=0.25).mean_trader_total == 250.0


def test_caps_by_payout_number():
    res = paid(1000, max_payout_steps=[500, 800])
    assert res.mean_trader_total == 500 + 800 + 800


def test_first_payout_moves_the_threshold():
    # 1000 profit, threshold moves to the start balance, so one cent stays behind
    res = paid(1000, horizon=1, after_payout_floor=0.0)
    assert res.mean_trader_total == pytest.approx(999.99)
    # after that the account has no room: one losing day ends it
    r = PayoutRules(size=50000.0, max_drawdown=2000.0, horizon_days=4, after_payout_floor=0.0)
    pool = pool_from_days(np.array([1000.0, -100.0]))
    res = simulate_funded(pool, r, 4000, seed=3)
    assert res.breached > 0.3


# ---------------------------------------------------------------- API
RULES = dict(size=50000, max_drawdown=2000, target=3000)


def csv(pnl, n=90, mae=None):
    rows, d = [], date(2025, 1, 6)
    while len(rows) < n:
        if d.weekday() < 5:
            v = pnl(len(rows))
            rows.append(f"{d},{v}" + ("" if mae is None else f",{min(v, -mae)},{max(v, mae)}"))
        d += timedelta(1)
    head = "date,pnl" if mae is None else "date,pnl,mae,mfe"
    return head + "\n" + "\n".join(rows)


def post(path, body):
    res = TestClient(app).post(path, json=body)
    assert res.status_code == 200, res.text
    return res.json()


def test_today_ranks_every_mix_and_holds_back_the_newest_third():
    good = {"name": "good", "trades_csv": csv(lambda i: 300)}
    bad = {"name": "bad", "trades_csv": csv(lambda i: -300)}
    res = post("/funded/today", {"lists": [good, bad], "rules": RULES, "n_sims": 200,
                                 "start": {"balance": 51000, "threshold": 49000}})
    assert [r["lists"] for r in res["rows"]] == [["good"], ["good", "bad"], ["bad"]]
    top = res["rows"][0]
    assert (top["choose"]["pass_rate"], top["newer"]["pass_rate"], top["breach_next_day"]) == (1.0, 1.0, 0.0)
    assert res["shared_days"] == 90 and res["cut"] == "2025-03-28"
    assert top["choose"]["median_days_left"] == 7          # 2000 to go at 300 a day


def test_today_with_little_history_holds_nothing_back():
    res = post("/funded/today", {"lists": [{"name": "a", "trades_csv": csv(lambda i: 100, n=30)}], "rules": RULES, "n_sims": 200})
    assert res["cut"] is None and res["rows"][0]["newer"] is None


def test_today_one_day_breach_risk():
    res = post("/funded/today", {"lists": [{"name": "a", "trades_csv": csv(lambda i: -600)}], "rules": RULES, "n_sims": 200,
                                 "start": {"balance": 48500, "threshold": 48000}})
    assert res["rows"][0]["breach_next_day"] == 1.0


def test_simulate_applies_contract_limit_and_says_when_it_cannot():
    rules = {**RULES, "max_days": 10, "size_tiers": [{"from_profit": 0, "minis": 2}]}
    lst = {"name": "a", "trades_csv": csv(lambda i: 500, n=30), "contracts": 4, "minis": 1}
    run = post("/funded/simulate", {"lists": [lst], "rules": rules, "n_sims": 200})["runs"][0]
    assert run["median_days_to_pass"] == 3 and "scaled down" in run["notes"][0]   # 2000 a day cut to 1000
    lst.pop("minis")
    run = post("/funded/simulate", {"lists": [lst], "rules": rules, "n_sims": 200})["runs"][0]
    assert run["median_days_to_pass"] == 2 and "contract limit was not applied" in run["notes"][0]


def test_open_loss_check_skipped_only_when_allowed():
    lst = {"name": "a", "trades_csv": csv(lambda i: 500, n=30)}
    body = {"lists": [lst], "rules": {**RULES, "check_open_pnl": True, "max_days": 10}, "n_sims": 200}
    assert "MAE and MFE" in post("/funded/simulate", body)["runs"][0]["error"]
    run = post("/funded/simulate", {**body, "open_pnl_if_available": True})["runs"][0]
    assert run["pass_rate"] == 1.0 and "optimistic" in run["notes"][0]


def test_says_when_the_contract_limit_cut_the_days():
    rules = {**RULES, "max_days": 10, "size_tiers": [{"from_profit": 0, "minis": 2}]}
    lst = {"name": "a", "trades_csv": csv(lambda i: 500, n=30), "contracts": 4, "minis": 1}
    notes = post("/funded/simulate", {"lists": [lst], "rules": rules, "n_sims": 200})["runs"][0]["notes"]
    assert any("up to 4 mini contracts" in n for n in notes)
    assert post("/funded/today", {"lists": [lst], "rules": rules, "n_sims": 200})["notes"] == notes


def test_profit_goal_and_consistency_change_with_the_payout_number():
    # 1000 a day: the first payout needs 3000 of new profit, later ones 1000
    res = paid(1000, horizon=5, min_cycle_profit_steps=[3000, 1000], max_payout_steps=[500])
    assert (res.mean_days_to_first_payout, res.mean_payouts, res.mean_trader_total) == (3.0, 3.0, 1500.0)
    # equal days: a best day of 20% needs 5 of them, 50% needs 2 after the first payout
    res = paid(100, horizon=7, consistency_steps=[20, 50], max_payout_steps=[50])
    assert (res.mean_days_to_first_payout, res.mean_payouts) == (5.0, 2.0)


def test_instant_account_has_no_evaluation():
    lst = {"name": "a", "trades_csv": csv(lambda i: 500, n=30)}
    body = {"lists": [lst], "rules": {**RULES, "eval_fee": 300}, "instant": True, "n_sims": 200,
            "payout": {"horizon_days": 5, "max_payout": 100, "n_accounts": 100}}
    out = post("/funded/simulate", body)["runs"][0]
    assert out["instant"] and "pass_rate" not in out and "sizes" not in out
    assert out["funded"]["mean_trader_total"] == 500 and out["funded"]["net_per_funded"] == 200


def test_daily_limit_that_fails_only_under_the_starting_balance():
    r = dict(size=50000.0, max_drawdown=5000.0, daily_loss_limit=500.0, daily_loss_mode="fail_below_start")
    # already under the start: the limit ends the account
    assert run(-600, start=Start(balance=49900.0, threshold=45000.0), max_days=1, **r) == (DLL, 1)
    # with 2000 of profit the same day only ends the day
    assert run(-600, start=Start(balance=52000.0, threshold=47000.0), max_days=1, **r)[0] == TIME
    trades = pool_from_trade_days([[(-600.0, -600.0, 0.0)]] * 5, np.ones(5, dtype=bool))
    assert run(None, pool=trades, start=Start(balance=49900.0, threshold=45000.0), max_days=1, check_open_pnl=True, **r) == (DLL, 1)
