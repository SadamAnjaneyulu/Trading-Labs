import numpy as np

from engine import bias_sd as sd
from engine import bias_sweep as bias
from engine.option_orb import SESSION_MINUTES, charges


def chain(call_open=50.0, call_close=20.0, put_open=40.0, put_close=10.0, strikes=(24900.0, 25000.0, 25100.0, 25200.0)):
    strikes = np.array(strikes)
    o = np.full((2, len(strikes), SESSION_MINUTES), np.nan)
    c = o.copy()
    ci, pi = list(strikes).index(25200.0), list(strikes).index(24900.0)
    o[0, ci, sd.ENTRY], c[0, ci, sd.LAST] = call_open, call_close
    o[1, pi, sd.ENTRY], c[1, pi, sd.LAST] = put_open, put_close
    return strikes, o, c


def test_levels_and_strikes_never_sit_inside_the_level():
    lower, upper = sd.levels(25000.0, 0.0001)            # SD = 1%
    assert np.isclose(upper, 25000 * np.exp(0.01)) and np.isclose(lower, 25000 * np.exp(-0.01))
    put, call = sd.strikes_for(lower, upper, 100.0)
    assert put <= lower and call >= upper and call - upper < 100 and lower - put < 100
    assert np.isnan(sd.levels(25000.0, np.nan)[0]) and np.isnan(sd.levels(np.nan, 0.0001)[1])
    # a level exactly on a strike keeps that strike
    assert sd.strikes_for(24900.0, 25200.0, 100.0) == (24900.0, 25200.0)


def test_trade_prices_both_legs_with_costs_and_needs_both_prices():
    net, prem = sd.trade(chain(), 24900.0, 25200.0, sd.ENTRY, sd.LAST, 1.0, 20)
    call = (50 - 1) - (20 + 1) - charges(21.0, 49.0, 20)
    put = (40 - 1) - (10 + 1) - charges(11.0, 39.0, 20)
    assert np.isclose(net, call + put) and prem == 90.0
    assert sd.trade(chain(call_close=np.nan), 24900.0, 25200.0, sd.ENTRY, sd.LAST, 1.0, 20) is None
    assert sd.trade(chain(), 24800.0, 25200.0, sd.ENTRY, sd.LAST, 1.0, 20) is None      # no such strike


def test_inside_measures_the_close_and_the_touches():
    high = np.full(SESSION_MINUTES, 25000.0)
    low = np.full(SESSION_MINUTES, 25000.0)
    close = np.full(SESSION_MINUTES, 25000.0)
    got = sd.inside(24900.0, 25100.0, high, low, close)
    assert got == {"close": True, "to_exit": True, "to_close": True}
    high[sd.LAST + 5] = 25200.0                          # touches after 15:00 only
    got = sd.inside(24900.0, 25100.0, high, low, close)
    assert got["to_exit"] and not got["to_close"]
    high[sd.ENTRY + 3] = 25200.0
    assert not sd.inside(24900.0, 25100.0, high, low, close)["to_exit"]
    close[-1] = 26000.0
    assert not sd.inside(24900.0, 25100.0, high, low, close)["close"]
    assert sd.inside(np.nan, 25100.0, high, low, close) is None


def test_summarise_counts_days_without_a_trade_as_zero():
    net = np.array([10.0, np.nan, -5.0, 20.0])
    spot = np.full(4, 1000.0)
    out = sd.summarise(net, spot, np.ones(4, bool))
    assert out["trades"] == 3 and out["win"] > 60 and np.isclose(out["mean_points"], 25 / 3)
