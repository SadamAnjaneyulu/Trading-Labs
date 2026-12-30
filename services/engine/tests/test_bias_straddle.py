"""The expiry by expiry straddle, on one made up day."""
import numpy as np

from engine import bias_fly as fly
from engine import bias_straddle as st

from test_bias_fly import chain


def test_atm_straddle_is_the_plain_straddle_and_a_missing_strike_is_no_trade():
    net, premium = st.straddle(chain(), 10000.0, 0)
    plain = fly.trade(chain(), 10000.0, fly.ENTRY, fly.LAST, 1.0, False, None)
    assert np.isclose(net, plain["net"]) and premium == 200.0
    assert st.straddle(chain(), 10000.0, 1) is None                # no 10100 call in the made up chain
    assert st.straddle(chain(), float("nan"), 0) is None
