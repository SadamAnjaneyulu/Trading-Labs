"""Hand checked cases for the option opening range breakout."""
from datetime import date

import numpy as np
import pytest

from engine.option_orb import Day, OptionTestError, Rule, charges, index_exit, nearest_expiry, run, signal

D0 = (date(2024, 1, 2) - date(1970, 1, 1)).days


def day(n, rows):
    """rows: (minute, o, h, l, c) of the index."""
    m, o, h, l, c = (np.array(x, dtype=float) for x in zip(*rows))
    return Day(n, m.astype(int), o, h, l, c)


def flat(start, stop, price):
    return [(m, price, price, price, price) for m in range(start, stop)]


# Range 99..102 over minutes 0..4; minute 5..9 (one 5 minute bar) closes 103 above it; entry at minute 10.
BREAK_UP = [(0, 100, 101, 99, 100), (1, 100, 102, 100, 101), (2, 101, 101, 100, 100), (3, 100, 101, 100, 101), (4, 101, 101, 100, 101)] + \
    [(m, 101, 103, 101, 102) for m in range(5, 9)] + [(9, 102, 103, 102, 103)] + [(10, 103, 104, 103, 104)] + flat(11, 375, 104)


def leg(price, start=0, stop=375):
    m = np.arange(start, stop)
    return (m, np.full(len(m), float(price)), np.full(len(m), float(price)))


def test_signal_on_the_bar_close_and_levels():
    s = signal(Rule(), day(D0, BREAK_UP), 99.0)
    assert s["side"] == "C" and s["entry_minute"] == 10 and s["index_entry"] == 103
    assert s["stop"] == 99 and s["target"] == pytest.approx(103 + 1.5 * 4)


def test_window_and_gap_filter():
    assert signal(Rule(window_minutes=4), day(D0, BREAK_UP), 99.0) is None      # the 5 minute bar closes at minute 10
    assert signal(Rule(gap_filter="with_gap"), day(D0, BREAK_UP), 101.0) is None  # opened 100 below 101: a gap down
    assert signal(Rule(gap_filter="with_gap"), day(D0, BREAK_UP), 99.0)["side"] == "C"
    assert signal(Rule(gap_filter="with_gap"), day(D0, BREAK_UP), 100.0) is None  # no gap


def test_target_exit_sells_the_next_minute():
    rows = BREAK_UP[:11] + [(11, 104, 109.5, 104, 109)] + flat(12, 375, 109)
    s = signal(Rule(), day(D0, rows), 99.0)
    assert index_exit(Rule(), day(D0, rows), s) == (12, "target")


def test_a_minute_through_both_counts_as_the_stop():
    rows = BREAK_UP[:11] + [(11, 104, 110, 98, 104)] + flat(12, 375, 104)
    s = signal(Rule(), day(D0, rows), 99.0)
    assert index_exit(Rule(), day(D0, rows), s) == (12, "stop")


def test_session_end_and_a_whole_trade():
    expiry = date(2024, 1, 4)
    chain = {D0: {(100.0, "C"): leg(50), (105.0, "C"): leg(30), (105.0, "P"): leg(40)}}
    out = run(Rule(held_back_from="2024-06-01"), [day(D0, BREAK_UP)], [expiry], lambda e: chain)
    t = out["built_on"]["trades"][0]
    # The strike nearest the signal close 103 is 105. Bought at 30 + 1 slippage at 09:25, sold at 30 - 1 at 15:20.
    assert (t["strike"], t["right"], t["bought"], t["sold"], t["reason"]) == (105.0, "C", "09:25", "15:20", "session_end")
    assert t["pnl_points"] == pytest.approx(29 - 31 - charges(31, 29, 65), abs=1e-3)
    assert out["built_on"]["metrics"]["total_trades"] == 1 and out["held_back"] == {"read": False}


def test_held_back_days_are_not_read_unless_asked():
    later = D0 + 200
    chain = {D0: {(105.0, "C"): leg(30)}, later: {(105.0, "C"): leg(30)}}
    days = [day(D0, BREAK_UP), day(later, BREAK_UP)]
    shut = run(Rule(held_back_from="2024-03-01"), days, [date(2024, 1, 4), date(2024, 7, 25)], lambda e: chain)
    assert shut["built_on"]["sessions"] == 1 and shut["held_back"] == {"read": False}
    opened = run(Rule(held_back_from="2024-03-01", read_held_back=True), days, [date(2024, 1, 4), date(2024, 7, 25)], lambda e: chain)
    assert opened["held_back"]["metrics"]["total_trades"] == 1


def test_expiry_choice():
    e = [date(2024, 1, 4), date(2024, 1, 11)]
    assert nearest_expiry(e, date(2024, 1, 4), Rule()) == date(2024, 1, 4)
    assert nearest_expiry(e, date(2024, 1, 4), Rule(expiry_day="next")) == date(2024, 1, 11)
    assert nearest_expiry(e, date(2024, 3, 1), Rule()) is None


def test_bad_settings_are_refused():
    with pytest.raises(OptionTestError):
        Rule(range_minutes=7, signal_minutes=5).check()


def test_charges_match_the_published_rates():
    # Rs 40 brokerage on a 65 lot, fees on 100 points traded, STT on the 60 sold, stamp on the 40 bought.
    assert charges(40, 60, 65) == pytest.approx((40 / 65 + 0.0003553 * 100 + 0.000001 * 100) * 1.18 + 0.0015 * 60 + 0.00003 * 40)


def test_a_late_fill_counts_only_the_minutes_it_was_held():
    rows = BREAK_UP[:11] + [(11, 104, 104, 98, 104)] + flat(12, 375, 104)   # the stop is reached at minute 11
    s = signal(Rule(), day(D0, rows), 99.0)
    assert index_exit(Rule(), day(D0, rows), s) == (12, "stop")
    assert index_exit(Rule(), day(D0, rows), s, held_from=12) == (Rule().exit_minute(), "session_end")
