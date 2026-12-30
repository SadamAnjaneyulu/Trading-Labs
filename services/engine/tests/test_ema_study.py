"""Hand checked cases for the Triple EMA study."""
from datetime import date

import numpy as np
import pandas as pd
import pytest

from engine.ema_study import (IN_OPEN, Minutes, futures_net, globex_minutes, india, on_futures, positions, signals,
                              us)
from engine.overnight_study import futures_charges

D = (date(2024, 1, 2) - date(1970, 1, 1)).days


def bars(close, day=D, start=IN_OPEN, high=None, low=None, open_=None):
    c = np.asarray(close, float)
    n = len(c)
    o = c.copy() if open_ is None else np.asarray(open_, float)
    return Minutes(np.full(n, day), np.arange(start, start + n), o, c.copy() if high is None else np.asarray(high, float),
                   c.copy() if low is None else np.asarray(low, float), c)


def two_days(a, b):
    return Minutes(*(np.concatenate([getattr(a, k), getattr(b, k)]) for k in ("day", "minute", "o", "h", "l", "c")))


def test_a_turn_up_and_down_signals_at_the_next_minute_after_the_bar():
    close = [100] * 60 + [110] * 60 + [90] * 60              # three 60 minute bars worth of steps
    m = bars([100] * 240 + close + [90] * 60)
    got = signals(m, 60, IN_OPEN)
    assert got[0] == (360, 1)                                # the bar of minutes 300 to 359 closes at 110
    assert got[1] == (420, -1)                               # the next bar closes at 90
    assert signals(bars([100] * 600), 60, IN_OPEN) == []     # no cross on flat prices


def test_reverse_same_side_ignored_and_open_trade_left_out():
    m = bars([100, 101, 102, 103, 104, 105], open_=[100, 101, 102, 103, 104, 105])
    got = positions(m, [(1, 1), (2, 1), (4, -1)])
    assert [(t["side"], t["entry_price"], t["exit_price"], t["reason"]) for t in got] == [(1, 101, 104, "reverse")]


def test_target_from_the_next_minute_and_at_the_open_when_gapped():
    m = bars([100] * 5, high=[100, 110, 100, 103, 100])      # minute 1 is the entry: its high does not count
    got = positions(m, [(1, 1)])
    assert [(t["exit"], t["exit_price"], t["reason"]) for t in got] == [(3, 102.0, "target")]
    m = bars([100, 100, 100, 95], open_=[100, 100, 100, 95])
    got = positions(m, [(1, -1)])
    assert [(t["exit"], t["exit_price"]) for t in got] == [(3, 95.0)]          # past 98 at the open


def test_target_measured_on_the_traded_price_when_given():
    m = bars([50] * 3, high=[50, 50, 53])
    got = positions(m, [(1, 1)], level=np.full(3, 150.0))    # 2% of 150 is 3 points
    assert got[0]["exit_price"] == 53.0


def futures(expiry_day_prices, next_prices):
    near, far = date(2024, 1, 2), date(2024, 1, 25)
    return {near: expiry_day_prices, far: next_prices}


def test_futures_roll_on_expiry_day():
    index = two_days(bars([100] * 375), bars([100] * 375, day=D + 1))
    first = bars([200] * 375)
    second = two_days(bars([210] * 375), bars([215] * 375, day=D + 1))
    trade = [{"side": 1, "entry": 10, "exit": 380, "entry_price": 100.0, "exit_price": 100.0, "reason": "reverse"}]
    filled, unfilled = on_futures(index, trade, futures(first, second))
    assert unfilled == 0 and filled[0]["legs"] == [(200.0, 200.0), (210.0, 215.0)]
    a = 0 - 2 - futures_charges(201, 199, 65)                # each leg pays slippage both ways
    b = (214 - 211) - futures_charges(211, 214, 65)
    assert futures_net(filled[0], "nse", 65, 1.0) == pytest.approx(a + b)
    assert futures_net(filled[0], "bse", 65, 1.0) > futures_net(filled[0], "nse", 65, 1.0)


def test_a_missing_future_leaves_the_trade_out():
    index = bars([100] * 375)
    trade = [{"side": 1, "entry": 10, "exit": 20, "entry_price": 100.0, "exit_price": 100.0, "reason": "reverse"}]
    assert on_futures(index, trade, {date(2024, 6, 27): bars([1] * 375)}) == ([], 1)


def test_the_two_runs_print_numbers_for_both_markets():
    rng = np.random.default_rng(1)
    days = [bars(100 + np.cumsum(rng.normal(0, 0.3, 375)), day=D + i) for i in range(5)]
    index = days[0]
    for x in days[1:]:
        index = two_days(index, x)
    out = india(index, {date(2024, 1, 25): index}, "nse", 65)
    assert [r["way"].split()[0] for r in out] == ["index,", "near", "near"] * 2
    plain = out[0]["rows"][0][1]
    assert plain["total_trades"] > 0 and out[2]["rows"][0][1]["return_pct"] < out[1]["rows"][0][1]["return_pct"]
    cme = us(index, index, "ES")
    assert len(cme) == 4 and cme[1]["rows"][0][1]["return_pct"] < cme[0]["rows"][0][1]["return_pct"]


def test_globex_sessions_start_the_evening_before():
    ts = pd.to_datetime(["2024-01-02 22:59", "2024-01-02 23:00", "2024-01-03 15:30"], utc=True)    # 16:59, 17:00, 09:30 CT
    frame = pd.DataFrame({"ts": ts, "session_date": [date(2024, 1, 2), date(2024, 1, 3), date(2024, 1, 3)],
                          "open": [1.0, 2, 3], "high": [1.0, 2, 3], "low": [1.0, 2, 3], "close": [1.0, 2, 3]})
    m = globex_minutes(frame)
    assert list(m.minute) == [1439, 0, 990] and list(m.day - m.day[0]) == [0, 1, 1]
