"""The opening range breakout's optional gap filter and entry window."""
import pytest

from engine.backtest import BacktestError, expand_grid, run_backtest
from tests.test_backtest import EX, S1, bars, orb

PREV_DOWN = [(110, 110, 99, 99)] * 3              # previous session closes at 99: S1 opens at 100, a gap up
PREV_UP = [(101, 101, 101, 101)] * 3              # previous close 101: S1 opens at 100, a gap down
FLAT = [(100, 100, 100, 100)] * 3                 # previous close 100: no gap
# Range 99..102, then a break below: close 98.5 < 99.
DOWN_BREAK = [(100, 101, 99, 100), (100, 102, 99, 101), (100, 100, 98, 98.5), (98.5, 99, 97, 97.5), (97.5, 98, 96, 97)]


def trades(sessions, **kw):
    return run_backtest("opening_range_breakout", orb(**kw), bars(sessions), EX)["trades"]


def test_gap_up_takes_the_long_break():
    t = trades([PREV_DOWN, S1], gap_filter="with_gap")
    assert len(t) == 1 and t[0]["side"] == "long" and t[0]["entry"] == 103


def test_gap_down_skips_a_long_break():
    assert trades([PREV_UP, S1], gap_filter="with_gap") == []


def test_gap_down_takes_the_short_break():
    t = trades([PREV_UP, DOWN_BREAK], gap_filter="with_gap")
    assert len(t) == 1 and t[0]["side"] == "short"


def test_gap_up_ignores_a_short_break():
    assert trades([PREV_DOWN, DOWN_BREAK], gap_filter="with_gap") == []


def test_no_gap_and_first_session_trade_nothing():
    assert trades([FLAT, S1], gap_filter="with_gap") == []
    assert trades([S1], gap_filter="with_gap") == []


def test_without_the_filter_both_sessions_trade():
    assert len(trades([PREV_DOWN, S1])) == 1      # the first session never breaks its range in this data
    assert len(trades([PREV_UP, DOWN_BREAK])) == 1


def test_entry_window_counts_only_early_breaks():
    late = [(100, 101, 99, 100), (100, 102, 99, 101), (101, 101.5, 100, 101), (101, 103, 100, 103), (103, 104, 102, 103), (103, 104, 102, 104)]
    assert trades([late], entry_window_bars=1) == []
    assert len(trades([late], entry_window_bars=2)) == 1


def test_optional_settings_stay_out_of_older_requests():
    assert "gap_filter" not in expand_grid("opening_range_breakout", orb())[0]
    with pytest.raises(BacktestError):
        expand_grid("opening_range_breakout", orb(gap_filter="against"))
