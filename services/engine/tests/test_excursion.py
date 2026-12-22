"""MAE and MFE end where the trade ends: the rest of the exit bar is not the trade's."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine.backtest import Bars, Execution, simulate

EX = Execution(point_value=1, contracts=1, cost_per_contract=0, slippage_points=0, intrabar="stop_first", capital=10_000)


def bars(rows):
    day = date(2024, 1, 2)
    ts = [int((datetime(2024, 1, 2, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=5 * i)).timestamp() * 1e6) for i in range(len(rows))]
    o, h, l, c = (np.array([r[k] for r in rows], dtype=float) for k in range(4))
    return Bars(np.array(ts), np.zeros(len(rows), dtype=np.int64), [day], o, h, l, c)


def one_trade(rows, side, **exits):
    b = bars(rows)
    p = {"stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": False, **exits}
    entry = np.zeros(b.n, dtype=np.int8)
    entry[1] = side
    first, last = b.session_bounds()
    trades, _, _ = simulate("x", p, b, EX, first, last, sig=(entry, np.zeros(b.n, dtype=np.int8), np.full(b.n, np.nan)))
    return trades[0][0]


FLAT = (100, 100.5, 99.5, 100)
STOP = {"stop_type": "points", "stop_value": 1}
TARGET = {"target_type": "points", "target_value": 1}


@pytest.mark.parametrize("side,last,exits,mae,mfe", [
    (1, (100, 100.5, 90, 91), STOP, -1, 0.5),       # long stopped at 99: the fall to 90 came after
    (-1, (100, 110, 99.5, 109), STOP, -1, 0.5),     # short stopped at 101
    (1, (100, 130, 99.5, 129), TARGET, -0.5, 1),    # long target at 101: the run to 130 came after
    (-1, (100, 100.5, 70, 71), TARGET, -0.5, 1),    # short target at 99
    (1, (97, 120, 80, 100), STOP, -3, 0.5),         # opened through the stop: out at 97, nothing later counts
    (1, (104, 120, 80, 100), TARGET, -0.5, 4),      # opened through the target: out at 104
])
def test_excursions_stop_at_the_fill(side, last, exits, mae, mfe):
    t = one_trade([FLAT, FLAT, last], side, **exits)
    assert (t.mae, t.mfe) == pytest.approx((mae, mfe))
