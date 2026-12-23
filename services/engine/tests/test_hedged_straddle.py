import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import hedged_straddle as hs
from engine.options import black76

STRIKE = 25000.0


def path(seed, vol, implied, sessions=5, per_day=360):
    """A random walk with yearly volatility `vol` on the calendar clock, and legs priced at `implied`."""
    rng = np.random.default_rng(seed)
    start = int(datetime(2026, 1, 5, 3, 50, tzinfo=timezone.utc).timestamp())
    at = np.concatenate([start + d * 86400 + 60 * np.arange(per_day) for d in range(sessions)]).astype(float)
    day = np.repeat(np.arange(sessions), per_day)
    minute = np.tile(np.arange(per_day) + 5, sessions) - 5
    steps = np.diff(at) / hs.YEAR
    moves = rng.standard_normal(len(steps)) * vol * np.sqrt(steps) - 0.5 * vol ** 2 * steps
    index = STRIKE * np.exp(np.r_[0.0, np.cumsum(moves)])
    expiry = at[-1] + 15 * 60
    T = hs.years_left(at, expiry)
    call, put = (np.array([float(black76(f, STRIKE, t, implied, 0.0, side)) for f, t in zip(index, T)])
                 for side in (True, False))
    return at, day, minute, index, call, put, expiry


def gross(seed, vol, implied, name):
    at, day, minute, index, call, put, expiry = path(seed, vol, implied)
    w = hs.week(at, day, minute, index, call, put, STRIKE, expiry, float(call[0] + put[0]))
    return w["option"] + w[name]["made"]


def test_the_delta_is_read_from_the_prices():
    T = 4 / 365
    call, put = (float(black76(25200.0, STRIKE, T, 0.14, 0.0, side)) for side in (True, False))
    from engine.options import greeks
    want = sum(greeks(25200.0, STRIKE, T, 0.14, 0.0, side)["delta"] for side in (True, False))
    assert hs.straddle_delta(25200.0, STRIKE, T, call, put) == pytest.approx(float(want), abs=1e-3)
    assert hs.straddle_delta(25200.0, STRIKE, T, 200.0, 0.0) == 1.0


def test_a_hedged_sale_earns_the_gap_between_implied_and_what_happened():
    seeds = range(12)
    rich = np.array([gross(s, 0.10, 0.18, "half_hour") for s in seeds])
    cheap = np.array([gross(s, 0.22, 0.12, "half_hour") for s in seeds])
    assert (rich > 0).all() and cheap.mean() < 0
    # Hedging takes most of the luck of direction out.
    alone = np.array([gross(s, 0.15, 0.15, "none") for s in seeds])
    hedged = np.array([gross(s, 0.15, 0.15, "half_hour") for s in seeds])
    assert hedged.std() < 0.5 * alone.std()


def test_hedge_costs_and_orders_follow_the_schedule():
    at, day, minute, index, call, put, expiry = path(1, 0.15, 0.15)
    w = hs.week(at, day, minute, index, call, put, STRIKE, expiry, float(call[0] + put[0]))
    assert w["none"]["orders"] == 0 and w["none"]["cost"] == 0
    assert w["daily"]["orders"] <= 6 < w["half_hour"]["orders"]
    assert 0 < w["daily"]["cost"] < w["half_hour"]["cost"]
    assert w["none"]["net"] == pytest.approx(w["option"] - w["option_cost"])
    assert w["implied"] == pytest.approx(0.15, abs=1e-3)
    # One week holds only a few nights, so realised volatility is checked over several.
    seen = [hs.realised(p[0], p[3]) for p in (path(s, 0.15, 0.15) for s in range(12))]
    assert math.sqrt(np.mean(np.square(seen))) == pytest.approx(0.15, rel=0.15)


def test_a_hedge_made_at_one_price_and_closed_at_another_counts_the_move():
    at = np.array([0.0, 60.0, 120.0])
    index = np.array([100.0, 110.0, 120.0])
    flat = np.array([50.0, 50.0, 50.0])
    out = hs.hedge(at, index, flat, np.array([1e-9] * 3), 10.0, 1e9, np.array([True, False, False]))
    assert out["made"] == pytest.approx(20.0) and out["orders"] == 2


def test_summary_and_legs():
    out = hs.summary(np.array([10.0, -5.0, 20.0, -15.0]))
    assert out["trades"] == 4 and out["win_rate"] == 0.5 and out["profit_factor"] == 1.5
    assert out["return_points"] == 10 and out["max_drawdown_points"] == 15


def table(when, strikes, rights, opens, closes):
    return pa.table({"ts": pa.array(when, pa.timestamp("s", tz="UTC")), "strike": strikes, "right": rights,
                     "open": opens, "close": closes})


def test_legs_start_at_the_sale_and_then_take_the_latest_trade():
    t = table([100, 100, 100, 220, 160], [100.0, 100.0, 150.0, 100.0, 100.0], ["C", "P", "C", "C", "P"],
              [5.0, 4.0, 1.0, 6.0, 3.5], [5.5, 4.5, 1.0, 6.5, 3.0])
    strike, call, put, sold = hs.price_legs(t, np.array([100, 160, 220]), 120.0)
    assert strike == 100 and sold == 9.0
    assert call.tolist() == [5.0, 5.5, 5.5, 6.5] and put.tolist() == [4.0, 4.5, 3.0, 3.0]
    # A trade at a minute that has no index bar still counts from the next bar on.
    later = hs.price_legs(table([100, 100, 150], [100.0] * 3, ["C", "P", "C"], [5.0, 4.0, 9.0], [5.5, 4.5, 9.5]),
                          np.array([100, 220]), 100.0)
    assert later[1].tolist() == [5.0, 5.5, 9.5]


def test_a_week_whose_first_session_has_no_index_bars_is_seen():
    open_ist = 3 * 3600 + 45 * 60
    t = table([86400 * 11 + open_ist, 86400 * 12 + open_ist], [100.0, 100.0], ["C", "C"], [1.0, 1.0], [1.0, 1.0])
    assert hs.missing_first_day(t, 10, 12) and not hs.missing_first_day(t, 10, 11)
