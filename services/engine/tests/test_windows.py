"""A backtest measures Sharpe and trades per day over its whole test period, not first trade to last trade."""
from datetime import date

import numpy as np

from engine.backtest import run_backtest
from engine.deepstats import deep_backtest
from engine.metrics import compute_metrics
from engine.research import score_code_sets, score_trades
from engine.trades import Trade, daily_series
from test_golden import EX, random_walk

# Slow averages need many bars, so the first sessions cannot trade.
PARAMS = {"fast": 5, "slow": 100, "direction": "both", "stop_type": "none", "stop_value": 0, "target_type": "none",
          "target_value": 0, "intraday": True}


def period_days(first: date, last: date) -> int:
    return len(daily_series([{}], first, last, skip_weekends=True))


def test_template_backtest_counts_every_session_and_the_rebuild_agrees():
    b = random_walk(4, sessions=40, per=20)
    r = run_backtest("ma_cross", PARAMS, b, EX)
    m = r["rows"][0]["metrics"]
    d = deep_backtest("ma_cross", PARAMS, b, EX)
    traded = [t["session"] for t in d["trades"]]
    assert traded and min(traded) > b.session_date[0].isoformat()  # otherwise this test proves nothing
    assert np.isclose(m["trades_per_day"], m["total_trades"] / period_days(b.session_date[0], b.session_date[-1]))
    assert d["metrics"] == {k: m[k] for k in d["metrics"]}


def test_code_grid_counts_every_session():
    b = random_walk(4, sessions=20, per=5)
    csv = f"{b.session_date[5].isoformat()}T04:00:00Z,10\n{b.session_date[6].isoformat()}T04:00:00Z,-4"
    m = score_code_sets([{}], [csv], b, EX)["rows"][0]["metrics"]
    assert np.isclose(m["trades_per_day"], 2 / period_days(b.session_date[0], b.session_date[-1]))


def test_scored_trade_list_uses_the_sessions_it_was_tested_on_when_given():
    sessions = [date(2024, 1, d) for d in (1, 2, 3, 4, 5, 8, 9, 10, 11, 12)]
    tr = [Trade(sessions[1], "", 100.0), Trade(sessions[2], "", -50.0), Trade(sessions[7], "", 30.0)]
    kw = dict(is_end=date(2024, 1, 5), n_trials=1, trial_sharpe_sd_annual=0.5, extra_costs=[1], monte_carlo_runs=0)
    r = score_trades(tr, 10_000, 252, sessions=sessions, **kw)
    assert r["all"]["trades_per_day"] == 3 / 10
    assert r["in_sample"]["trades_per_day"] == 2 / 5 and r["out_of_sample"]["trades_per_day"] == 1 / 5
    assert r["in_sample"]["cost_stress"][0]["trades_per_day"] == 2 / 5
    want = compute_metrics(tr[:2], 10_000, 252, window=(sessions[0], sessions[4]))
    assert r["in_sample"]["sharpe"] == want.sharpe
    # A pasted list has no known test period, so it still runs from its first trade to its last.
    assert score_trades(tr, 10_000, 252, **kw)["in_sample"]["trades_per_day"] == 1.0
