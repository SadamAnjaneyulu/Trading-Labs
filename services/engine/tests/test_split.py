"""A position held across the cutoff counts in sample up to the cutoff price, and only the rest out of sample."""
from datetime import date

import numpy as np
import pytest

from engine.backtest import Bars, Execution, head_bars, simulate_split
from engine.deepstats import deep_backtest
from engine.research import validate_grid

EX = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=10_000)
HOLD = {"stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": False}


def one_bar_days(closes):
    days = [date(2024, 1, 2 + i) for i in range(len(closes))]
    c = np.array(closes, dtype=float)
    return Bars(np.arange(len(c), dtype=np.int64) * 86_400_000_000, np.arange(len(c)), days, c.copy(), c + 0.5, c - 0.5, c)


def test_a_loss_made_before_the_cutoff_stays_in_sample():
    b = one_bar_days([100, 100, 90, 70, 72, 75, 75])
    entry = np.zeros(b.n, dtype=np.int8)
    entry[1] = 1
    sig = (entry, np.zeros(b.n, dtype=np.int8), np.full(b.n, np.nan))
    cutoff = b.session_date[3]
    trades, _ = simulate_split("x", HOLD, b, EX, cutoff, ({}, {}), sig=sig)
    inside = [t for t in trades if t.day <= cutoff]
    after = [t for t in trades if t.day > cutoff]
    assert [t.pnl for t in inside] == [-30] and [t.pnl for t in after] == [5]     # 100 -> 70, then 70 -> 75
    assert sum(t.pnl for t in trades) == -25                                      # nothing counted twice or lost
    assert head_bars(b, 4).n == 4


def test_validation_and_deeper_statistics_agree_on_the_in_sample():
    rng = np.random.default_rng(5)
    b = one_bar_days(100 + np.cumsum(rng.normal(0, 1, 28)))
    params = {"fast": 2, "slow": 5, "direction": "both", **HOLD}
    cutoff = b.session_date[17]
    seen = validate_grid("ma_cross", params, b, EX, cutoff)["rows"][0]["in_sample"]
    cut = validate_grid("ma_cross", params, head_bars(b, 20), EX, cutoff)["rows"][0]["in_sample"]
    deep = deep_backtest("ma_cross", params, b, EX, cutoff)["metrics"]
    assert seen == cut                      # later bars change nothing in sample
    for key in ("total_trades", "sharpe", "return_pct"):
        assert deep[key] == pytest.approx(seen[key]), key
