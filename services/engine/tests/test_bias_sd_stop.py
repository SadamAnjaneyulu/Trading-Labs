import numpy as np

from engine import bias_sd as sd
from engine import bias_sd_stop as st
from engine.option_orb import SESSION_MINUTES, charges


def chain(call_next_open=90.0, call_trigger_close=80.0, put_open=40.0, put_close=10.0):
    strikes = np.array([24900.0, 25200.0])
    o = np.full((2, 2, SESSION_MINUTES), np.nan)
    c = o.copy()
    o[0, 1, sd.ENTRY], c[0, 1, sd.LAST] = 50.0, 20.0                  # call: sold 50, at 15:00 it is 20
    o[0, 1, sd.ENTRY + 11], c[0, 1, sd.ENTRY + 10] = call_next_open, call_trigger_close
    o[1, 0, sd.ENTRY], c[1, 0, sd.LAST] = put_open, put_close
    return strikes, o, c


def test_trigger_needs_a_close_beyond_the_line():
    close = np.full(SESSION_MINUTES, 25000.0)
    assert st.trigger(close, 25100.0, True, sd.ENTRY, sd.LAST) is None
    close[sd.ENTRY + 10] = 25101.0
    assert st.trigger(close, 25100.0, True, sd.ENTRY, sd.LAST) == sd.ENTRY + 10
    assert st.trigger(close, 24900.0, False, sd.ENTRY, sd.LAST) is None
    close[sd.ENTRY + 4] = 24899.0
    assert st.trigger(close, 24900.0, False, sd.ENTRY, sd.LAST) == sd.ENTRY + 4
    close[:] = 25000.0
    close[sd.LAST] = 26000.0                       # the exit minute itself is not a trigger
    assert st.trigger(close, 25100.0, True, sd.ENTRY, sd.LAST) is None


def test_stop_buys_back_only_the_broken_side_at_the_next_minute_open():
    close = np.full(SESSION_MINUTES, 25000.0)
    close[sd.ENTRY + 10] = 25300.0
    spec = (sd.ENTRY, sd.LAST, 1.0, True, "next")
    net, prem, call_stopped, put_stopped = st.trade(chain(), 24900.0, 25200.0, 24900.0, 25200.0, close, spec, 20)
    call = (50 - 1) - (90 + 1) - charges(91.0, 49.0, 20)
    put = (40 - 1) - (10 + 1) - charges(11.0, 39.0, 20)
    assert np.isclose(net, call + put) and call_stopped and not put_stopped and prem == 90.0
    spec_close = (sd.ENTRY, sd.LAST, 1.0, True, "close")
    net2 = st.trade(chain(), 24900.0, 25200.0, 24900.0, 25200.0, close, spec_close, 20)[0]
    assert np.isclose(net2, ((50 - 1) - (80 + 1) - charges(81.0, 49.0, 20)) + put)
    # no price at the fill minute: no trade, nothing borrowed from other minutes
    assert st.trade(chain(call_next_open=np.nan), 24900.0, 25200.0, 24900.0, 25200.0, close, spec, 20) is None
    # without the stop the call runs to 15:00
    plain = (sd.ENTRY, sd.LAST, 1.0, False, "next")
    assert np.isclose(st.trade(chain(), 24900.0, 25200.0, 24900.0, 25200.0, close, plain, 20)[0],
                      ((50 - 1) - (20 + 1) - charges(21.0, 49.0, 20)) + put)
