"""A backtest grid deflates with its own spread of Sharpes, and equal moving averages do not cross."""
import math

import numpy as np

from engine.backtest import MIN_TRIAL_SD, Bars, _sma, grid_deflated_sharpe, signals
from engine.metrics import expected_max_sharpe, probabilistic_sharpe
from engine.research import student_t_p
from engine.validation import walk_forward_efficiency


class M:
    def __init__(self, sharpe):
        self.sharpe, self.days, self.skew, self.kurtosis = sharpe, 500, 0.0, 3.0


def graded(sharpes):
    rows = [{"metrics": {"dsr": "as it was"}} for _ in sharpes]
    grid_deflated_sharpe(rows, [M(s) for s in sharpes], 252)
    return [r["metrics"]["dsr"] for r in rows]


def test_a_wide_grid_is_deflated_by_its_own_spread():
    sharpes = [-2.0, -1.0, 0.0, 1.0, 2.0]
    sd = float(np.std(sharpes, ddof=1))
    star = expected_max_sharpe(5, sd / math.sqrt(252))
    assert graded(sharpes)[-1] == probabilistic_sharpe(2.0 / math.sqrt(252), star, 500, 0.0, 3.0)


def test_a_narrow_grid_is_never_graded_more_easily_than_before():
    assert float(np.std([1.0, 1.1, 1.2], ddof=1)) < MIN_TRIAL_SD
    assert graded([1.0, 1.1, 1.2]) == ["as it was"] * 3


def test_equal_averages_do_not_cross_on_rounding_noise():
    # Both averages are the same price on every bar of a flat market, whatever the running sum leaves behind.
    n = 400
    c = np.r_[np.linspace(100.05, 2000.05, 200), np.full(200, 2000.05)]
    day = [None]
    b = Bars(np.arange(n), np.zeros(n, dtype=np.int64), day, c.copy(), c.copy(), c.copy(), c)
    first, last = b.session_bounds()
    entry, *_ = signals("ma_cross", {"fast": 3, "slow": 7, "direction": "both", "stop_type": "none", "stop_value": 0,
                                     "target_type": "none", "target_value": 0, "intraday": False}, b, first, last)
    assert not entry[220:].any()


def test_walk_forward_annual_returns_use_the_calendar_given():
    r = walk_forward_efficiency([(0.1, 100, 0.05, 100)], 365)
    assert math.isclose(r["mean_is_annual"], 0.365) and math.isclose(r["wfe"], 0.5)


def test_time_of_day_p_values_use_students_t():
    # Published two sided critical values: each pair of t and degrees of freedom has p = 0.05 (or 0.01).
    for t, df, p in ((12.706, 1, 0.05), (2.776, 4, 0.05), (4.604, 4, 0.01), (2.228, 10, 0.05), (2.042, 30, 0.05), (1.96, 100000, 0.05)):
        assert abs(student_t_p(t, df) - p) < 1e-4, (t, df)
        assert student_t_p(-t, df) == student_t_p(t, df)
    assert student_t_p(0.0, 5) == 1.0 and student_t_p(1e9, 5) < 1e-30
