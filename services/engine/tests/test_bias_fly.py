"""The expiry day butterfly, on one made up day."""
import numpy as np

from engine import bias_fly as fly
from engine.option_orb import SESSION_MINUTES, charges

LOT = fly.LOT


def chain():
    strikes = np.array([9700.0, 10000.0, 10300.0])
    shape = (2, 3, SESSION_MINUTES)
    o, h, c = (np.full(shape, np.nan) for _ in range(3))
    for r in (0, 1):
        o[r, 1, fly.ENTRY], c[r, 1, fly.LAST] = 100.0, 50.0                  # sold legs: 100 in, 50 out
        h[r, 1, fly.ENTRY:fly.LAST + 1] = 100.0
        far = 2 if r == 0 else 0
        o[r, far, fly.ENTRY], c[r, far, fly.LAST] = 10.0, 5.0                # wings: 10 in, 5 out
    return strikes, o, h, c


def test_wing_is_two_and_a_half_percent_of_the_index():
    assert fly.wing(80000.0) == 2000.0 and fly.wing(10000.0) == 300.0


def test_butterfly_without_and_with_the_stop():
    sold = 2 * (99.0 - 51.0 - charges(51.0, 99.0, LOT))
    wings = 2 * (4.0 - 11.0 - charges(11.0, 4.0, LOT))
    t = fly.trade(chain(), 10000.0, fly.ENTRY, fly.LAST, 1.0, True, None)
    assert np.isclose(t["net"], sold + wings) and np.isclose(t["gross"], 2 * 50 + 2 * -5)
    assert t["stopped"] == {"C": None, "P": None}
    assert np.isclose(fly.trade(chain(), 10000.0, fly.ENTRY, fly.LAST, 1.0, False, None)["net"], sold)
    s = chain()
    s[2][0, 1, fly.ENTRY + 5] = 102.0                                          # the call's high passes 101.5
    s[1][1, 1, fly.ENTRY + 7] = 120.0                                          # the put opens above its stop: a gap
    s[2][1, 1, fly.ENTRY + 7] = 125.0
    t = fly.trade(s, 10000.0, fly.ENTRY, fly.LAST, 1.0, True, 1.5)
    assert t["stopped"] == {"C": 5, "P": 7}
    call = 99.0 - (101.5 + 1.0) - charges(102.5, 99.0, LOT)
    put = 99.0 - (120.0 + 1.0) - charges(121.0, 99.0, LOT)
    assert np.isclose(t["net"], call + put + wings)
    assert np.isclose(t["gross"], (100 - 101.5) + (100 - 120.0) - 10)


def test_a_day_with_a_leg_unpriced_is_left_out():
    c = chain()
    c[1][0, 2, fly.ENTRY] = np.nan                                             # the call wing has no entry price
    assert fly.trade(c, 10000.0, fly.ENTRY, fly.LAST, 1.0, True, None) is None
    assert fly.trade(c, 10000.0, fly.ENTRY, fly.LAST, 1.0, False, None) is not None


def test_run_and_metrics_count_priced_days():
    from datetime import date, timedelta
    sessions = [date(2024, 1, 1) + timedelta(days=i) for i in range(6)]
    spot = np.full(6, 10000.0)
    r = fly.run({1: chain(), 3: chain()}, spot, fly.ENTRY, fly.LAST, 1.0)
    assert r["_stops"]["priced"] == 2 and np.isfinite(r[fly.VARIANTS[0]]).sum() == 2
    assert np.isfinite(r["Straddle, no stop"][[1, 3]]).all() and np.isnan(r["Straddle, no stop"][0])
    t = fly.metrics_rows({v: r[v] for v in fly.VARIANTS}, spot, sessions, np.ones(6, bool))
    assert list(t["trades"]) == [2] * 5 and t["trades_per_day"].iloc[0] == 2 / 6
    assert (t["mean_low_bp"] <= t["mean_high_bp"]).all()
