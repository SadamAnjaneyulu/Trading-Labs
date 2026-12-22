"""One test per finding of the independent formula audit."""
import math

import numpy as np
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.funded import EvalRules, simulate_evaluation, wilson
from engine.metrics import compute_metrics
from engine.trades import parse_trades, parse_trades_report
from engine.validation import reality_check, stationary_bootstrap_indices

c = TestClient(app)
R = dict(size=50000, target=1000, max_drawdown=2000, max_days=21, eval_fee=100, activation_fee=50)


# C1: dates are sorted by value, not by text
def test_unpadded_and_slash_dates_sort_by_date():
    tr = parse_trades("2025-1-10,-50\n2025-1-9,100\n2025/01/30,500\n2025-01-06 10:00,1\n2025-01-06 9:30,2")
    assert [t.pnl for t in tr] == [2, 1, 100, -50, 500]
    m = compute_metrics(tr, 10000)
    assert m.net_pnl == 553 and m.days > 15  # Jan 6 .. Jan 30 business days, nothing dropped


def test_reversed_text_order_no_crash():
    r = c.post("/metrics", json={"trades_csv": "2025-1-9,100\n2025-1-10,-50", "capital": 10000})
    assert r.status_code == 200 and r.json()["days"] == 2


# C2: infinite / NaN profit factor is JSON safe
def test_single_winning_trade_returns_200():
    r = c.post("/metrics", json={"trades_csv": "2025-01-02,100", "capital": 10000})
    assert r.status_code == 200
    body = r.json()
    assert body["profit_factor"] is None and body["profit_factor_infinite"] is True
    assert body["sharpe"] is None  # one day, zero variance


def test_zero_trade_pf_none():
    r = c.post("/metrics", json={"trades_csv": "2025-01-02,0\n2025-01-03,0", "capital": 10000})
    assert r.status_code == 200 and r.json()["profit_factor"] is None


# C3: max_days bounded
def test_max_days_too_large_rejected():
    csv = "\n".join(f"2025-01-{d:02d},0" for d in range(1, 29))
    body = {"lists": [{"name": "A", "trades_csv": csv}],
            "rules": {"size": 50000, "target": 1000, "max_drawdown": 2000, "max_days": 10**12}}
    assert c.post("/funded/simulate", json=body).status_code == 422


# M1: invalid calendar date skipped, not a crash
def test_invalid_dates_skipped_and_counted():
    rep = parse_trades_report("date,pnl\n2025-02-30,100\n2025-13-01,5\n2025-02-03,7")
    assert [t.pnl for t in rep.trades] == [7] and rep.rejected_lines == 3


# M2: delimiter detection, decimal comma, quoted numbers
def test_semicolon_decimal_comma_and_quotes():
    assert [t.pnl for t in parse_trades("2025-01-02;12,5\n2025-01-03;-3,25")] == [12.5, -3.25]
    assert [t.pnl for t in parse_trades('2025-01-02,"1,234.50"\n2025-01-03,"-100"')] == [1234.5, -100]
    assert [t.pnl for t in parse_trades("2025-01-02\t10\n2025-01-03\t-4")] == [10, -4]


def test_a_comma_is_never_read_as_the_wrong_thing():
    pnl = lambda text: [t.pnl for t in parse_trades(text)]
    # A spreadsheet paste with thousands: a dot anywhere, or two commas, settles it.
    assert pnl("2025-01-02\t1,250\n2025-01-03\t-2,000.00") == [1250, -2000]
    assert pnl("2025-01-02\t1,250\n2025-01-03\t1,000,000") == [1250, 1000000]
    # A decimal comma file, told by a value that has no other reading.
    assert pnl("2025-01-02;1,250\n2025-01-03;-3,5") == [1.25, -3.5]
    assert pnl("2025-01-02;1.234,50") == [1234.5]
    # Nothing settles it: skipped and counted, not guessed.
    rep = parse_trades_report("2025-01-02\t1,250\n2025-01-03\t900")
    assert [t.pnl for t in rep.trades] == [900] and rep.rejected_lines == 1


# M3: min_days counts days with trades only
def test_min_days_counts_traded_days_only():
    days = np.array([1500.0] + [0.0] * 19)
    traded = np.array([True] + [False] * 19)
    rules = EvalRules(**{**R, "min_days": 5, "max_days": 40})
    r = simulate_evaluation(days, rules, 2000, traded=traded)
    # pass iff at least 5 of 40 draws hit the one traded day: P = P(Binomial(40, 1/20) >= 5)
    exact = 1 - sum(math.comb(40, k) * 0.05**k * 0.95**(40 - k) for k in range(5))
    assert r.pass_rate == pytest.approx(exact, abs=0.015)
    loose = simulate_evaluation(days, rules, 2000)  # without the mask every day counts
    assert loose.pass_rate > r.pass_rate + 0.5


# m1: Reality Check reports the best strategy's own Sharpe
def test_reality_check_sharpe_belongs_to_best_index():
    rng = np.random.default_rng(0)
    a = rng.normal(0.002, 0.05, 500)
    b = rng.normal(0.001, 0.005, 500)
    out = reality_check(np.column_stack([a, b]), n_boot=200)
    sr = lambda x: x.mean() / x.std(ddof=1) * math.sqrt(252)
    assert out.best_sharpe_annual == pytest.approx(sr(np.column_stack([a, b])[:, out.best_index]))
    assert out.max_sharpe_annual == pytest.approx(max(sr(a), sr(b)))


# m2: Wilson interval is not degenerate at 0 or 1
def test_wilson_interval():
    lo, hi = wilson(0.0, 1000)
    assert lo == pytest.approx(0, abs=1e-12) and hi > 0.001
    lo, hi = wilson(0.5, 10000)
    assert lo == pytest.approx(0.4902, abs=1e-3) and hi == pytest.approx(0.5098, abs=1e-3)


# m3: evals per funded is exactly 1/p and days to funded is E[days per attempt]/p
def test_evals_and_days_to_funded_identities():
    rules = EvalRules(**{**R, "max_days": None, "drawdown_type": "static"})
    r = simulate_evaluation(np.array([500.0, -500.0]), rules, 50000, seed=3)
    assert r.evals_per_funded == pytest.approx(1 / r.pass_rate)
    assert r.days_to_funded == pytest.approx(r.avg_days_per_attempt / r.pass_rate)
    assert r.median_days_to_funded is not None and r.capped_at_hard_limit


# m5: NaN / Infinity in JSON rejected
def test_non_finite_inputs_rejected():
    r = c.post("/validate/cost-stress", content='{"trades_csv":"2025-01-02,1","capital":1,"extra_costs":[NaN]}',
               headers={"content-type": "application/json"})
    assert r.status_code == 422


# m10: impossible rules rejected
def test_impossible_rules():
    with pytest.raises(ValueError):
        EvalRules(**{**R, "min_days": 30, "max_days": 21}).validate()
    with pytest.raises(ValueError):
        EvalRules(**{**R, "max_drawdown": 60000}).validate()


# vectorised stationary bootstrap keeps the block structure
def test_stationary_bootstrap_blocks():
    idx = stationary_bootstrap_indices(1000, 10.0, np.random.default_rng(1))
    steps = np.diff(idx) % 1000
    assert idx.min() >= 0 and idx.max() < 1000
    assert 0.85 < (steps == 1).mean() < 0.95  # continuation probability 1 - 1/10


# security review: date window, span cap, token, PBO work budget
def test_year_window_and_span():
    rep = parse_trades_report("0001-01-01,1\n9999-12-31,1\n2025-01-02,5")
    assert [t.pnl for t in rep.trades] == [5] and rep.rejected_lines == 2
    r = c.post("/metrics", json={"trades_csv": "1970-01-02,1\n2099-12-30,1", "capital": 1000})
    assert r.status_code == 422 and "60 years" in r.json()["detail"]


def test_vectorised_series_matches_definition():
    from datetime import date
    from engine.trades import daily_series_with_mask
    m = {date(2025, 1, 3): 5.0, date(2025, 1, 4): 2.0, date(2025, 1, 7): -1.0}  # Fri, Sat (traded), Tue
    v, t = daily_series_with_mask([m, {date(2025, 1, 3): 1.0}], date(2025, 1, 3), date(2025, 1, 7))
    assert v.tolist() == [6.0, 2.0, 0.0, -1.0] and t.tolist() == [True, True, False, True]  # Sun dropped, Mon flat
    v2, _ = daily_series_with_mask([m], date(2025, 1, 3), date(2025, 1, 7), skip_weekends=False)
    assert v2.tolist() == [5.0, 2.0, 0.0, 0.0, -1.0]


def test_engine_token(monkeypatch):
    import engine.api as api
    monkeypatch.setattr(api, "ENGINE_TOKEN", "s3cret")
    assert c.get("/health").status_code == 200
    body = {"trades_csv": "2025-01-02,1\n2025-01-03,-1", "capital": 100}
    assert c.post("/metrics", json=body).status_code == 401
    assert c.post("/metrics", json=body, headers={"authorization": "Bearer s3cret"}).status_code == 200


def test_pbo_work_budget():
    rows = np.zeros((20000, 100)).tolist()
    assert c.post("/validate/pbo", json={"returns": rows, "n_blocks": 20}).status_code == 413
