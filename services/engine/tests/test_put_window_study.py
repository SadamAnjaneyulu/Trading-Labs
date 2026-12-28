"""Hand checked cases for selling the at the money put for one hour."""
from datetime import date

import numpy as np
import pytest

from engine.option_orb import Day, charges
from engine.put_window_study import CLOSE_STRADDLE, Rule, minute_of, run, table

EPOCH = date(1970, 1, 1)
TUE, WED, THU = date(2024, 1, 2), date(2024, 1, 3), date(2024, 1, 4)
IN, OUT = minute_of("12:30"), minute_of("13:30")


def day(d, price=21_724.0):
    m = np.arange(375)
    p = np.full(375, price)
    return Day((d - EPOCH).days, m, p, p, p, p)


def leg(sold, bought, high=None, minutes=None):
    m = np.arange(375) if minutes is None else np.array(minutes)
    o = np.where(m < OUT, sold, bought).astype(float)
    h = o.copy()
    if high:
        h[m == high[0]] = high[1]
    return (m, o, h, o.copy())


def chains(by_day):
    return lambda expiry: {(d - EPOCH).days: {(k if isinstance(k, tuple) else (k, "P")): v for k, v in legs.items()}
                           for d, legs in by_day.items()}


def one(rule, legs, d=TUE, expiries=(THU,)):
    return run(rule, [day(d)], list(expiries), chains({d: legs}))


def test_times_are_minutes_after_the_open():
    assert IN == 195 and OUT == 255


def test_sells_the_nearest_strike_and_pays_slippage_and_charges():
    r = one(Rule(), {21_700.0: leg(100, 80), 21_750.0: leg(1, 500)})   # 21724 rounds to 21700
    t = r["trades"][0]
    assert t["strike"] == 21_700 and t["sold_at"] == "12:30" and t["bought_at"] == "13:30"
    cost = charges(81, 99, 65)
    assert t["pnl_points"] == pytest.approx(99 - 81 - cost, abs=1e-3)
    assert t["pnl"] == pytest.approx((99 - 81 - cost) * 65, abs=0.01)
    assert r["overall"]["total_trades"] == 1 and r["overall"]["return_pct"] == pytest.approx(t["pnl"] / 2000, abs=1e-6)
    assert "Trades: 1" in table(r)


def test_wrong_weekday_and_missing_strike_are_not_traded():
    assert one(Rule(), {21_700.0: leg(100, 80)}, d=WED)["trades"] == []
    r = one(Rule(), {21_750.0: leg(100, 80)})
    assert r["trades"] == [] and r["skipped"] == [("2024-01-02", "no option price at the entry")]


def test_late_fill_up_to_two_minutes_only():
    late = leg(100, 80, minutes=[IN + 2, OUT])
    assert one(Rule(), {21_700.0: late})["trades"][0]["sold_at"] == "12:32"
    assert one(Rule(), {21_700.0: leg(100, 80, minutes=[IN + 3, OUT])})["trades"] == []
    r = one(Rule(), {21_700.0: leg(100, 80, minutes=[IN, OUT + 3])})
    assert r["skipped"][0][1] == "no option price at the exit"


def test_stop_buys_back_the_next_minute():
    legs = {21_700.0: leg(100, 80, high=(IN + 5, 131.0))}
    assert one(Rule(), legs)["trades"][0]["reason"] == "time"
    t = one(Rule(stop_pct=30), legs)["trades"][0]
    assert t["reason"] == "stop" and t["bought_at"] == "12:36" and t["premium_bought"] == 100


def test_expiry_day_uses_the_same_or_the_next_week():
    weeks = (THU, date(2024, 1, 11))
    legs = {21_700.0: leg(100, 80)}
    assert one(Rule(), legs, d=THU, expiries=weeks)["trades"][0]["expiry"] == "2024-01-04"
    assert one(Rule(expiry_day="next"), legs, d=THU, expiries=weeks)["trades"][0]["expiry"] == "2024-01-11"
    r = one(Rule(), legs, expiries=(date(2024, 1, 11),))
    assert r["skipped"][0][1] == "no stored expiry within a week"


def test_held_back_days_are_not_read_unless_asked():
    d = date(2024, 11, 19)
    legs = {21_700.0: leg(100, 80)}
    assert run(Rule(), [day(d)], [date(2024, 11, 21)], chains({d: legs}))["sessions"] == 0
    assert len(one(Rule(read_held_back=True), legs, d=d, expiries=(date(2024, 11, 21),))["trades"]) == 1


def closing_leg(sold, last_close, minutes=None):
    m = np.arange(375) if minutes is None else np.array(minutes)
    o = np.full(len(m), float(sold))
    c = o.copy()
    c[-1] = last_close
    return (m, o, o.copy(), c)


def test_straddle_sells_both_and_buys_back_at_the_last_trade():
    legs = {(21_700.0, "C"): closing_leg(60, 40), (21_700.0, "P"): closing_leg(50, 70)}
    r = one(Rule(**CLOSE_STRADDLE), legs)
    t = r["trades"][0]
    assert t["sold_at"] == "15:15" and t["bought_at"] == "15:30"
    assert t["premium_sold"] == 110 and t["premium_bought"] == 110
    cost = charges(41, 59, 65) + charges(71, 49, 65)
    assert t["pnl_points"] == pytest.approx(-4 - cost, abs=1e-3)          # 1 point on each of four orders
    assert r["costs"] is None and r["group"]["total_trades"] == 1
    assert "Tue+Thu+Fri" in table(r)


def test_straddle_needs_both_legs_and_a_late_enough_last_trade():
    both = Rule(**CLOSE_STRADDLE)
    assert one(both, {(21_700.0, "P"): closing_leg(50, 70)})["skipped"][0][1] == "no option price at the entry"
    early = {(21_700.0, "C"): closing_leg(60, 40), (21_700.0, "P"): closing_leg(50, 70, minutes=range(360, 372))}
    assert one(both, early)["skipped"][0][1] == "no option price at the exit"
    assert one(both, {(21_700.0, "C"): closing_leg(60, 40), (21_700.0, "P"): closing_leg(50, 70)}, d=WED)["trades"]
