"""Skew on made up chains whose volatilities are known."""
import math

import numpy as np
import pytest

from engine.options import black76
from engine.skew import TIMES, at_days, chain_smile, readings, smile

R = 0.06
K = np.arange(23000.0, 27001.0, 50.0)


def line(F, level=0.12, slope=-0.6):
    """A smile that is a straight line in log strike."""
    return level + slope * np.log(K / F)


def prices(F, T, iv):
    calls = black76(F, K, T, iv, R, np.full(K.shape, True))
    puts = black76(F, K, T, iv, R, np.full(K.shape, False))
    return calls, puts


def test_flat_smile_has_no_skew():
    F, T = 25020.0, 7 / 365
    out = smile(F, K, np.full(K.shape, 0.15), T)
    assert out["skew"] == pytest.approx(0, abs=1e-12)
    assert out["atm"] == pytest.approx(0.15)
    assert out["put_strike"] < F < out["call_strike"]


def test_downward_smile_reads_the_two_wings_at_25_delta():
    F, T = 25000.0, 7 / 365
    iv = line(F)
    out = chain_smile(K, *prices(F, T, iv), T, R)
    assert out["atm"] == pytest.approx(0.12, abs=1e-4)
    assert out["skew"] > 0
    for strike, side, sign in ((out["put_strike"], out["put"], -1), (out["call_strike"], out["call"], 1)):
        # The IV matches the line at the interpolated strike, and that strike is where delta is 0.25.
        assert side == pytest.approx(0.12 - 0.6 * math.log(strike / F), abs=5e-4)
        sd = side * math.sqrt(T)
        d1 = (math.log(F / strike) + 0.5 * sd * sd) / sd
        assert 0.5 * math.erfc(-sign * d1 / math.sqrt(2)) == pytest.approx(0.25, abs=0.01)      # N(sign d1)


def test_a_wing_that_stops_short_of_25_delta_gives_nothing():
    F, T = 25000.0, 7 / 365
    near = (K > 24900) & (K < 25400)
    assert smile(F, K[near], line(F)[near], T) is None
    assert smile(F, K[K > F], line(F)[K > F], T) is None


def test_seven_days_is_a_straight_line_in_total_variance():
    a = {"atm": 0.20, "put": 0.24, "call": 0.18}
    b = {"atm": 0.10, "put": 0.12, "call": 0.09}
    T1, T2 = 1 / 365, 8 / 365
    out = at_days([(T2, b), (T1, a)])
    share = 6 / 7
    want = math.sqrt(((1 - share) * 0.2 ** 2 * T1 + share * 0.1 ** 2 * T2) / (7 / 365))
    assert out["atm"] == pytest.approx(want)
    assert out["days"] == pytest.approx([1, 8])
    assert out["skew"] == pytest.approx((out["put"] - out["call"]) / out["atm"])


def test_one_expiry_stands_alone_only_from_seven_days_out():
    a = {"atm": 0.12, "put": 0.14, "call": 0.11}
    assert at_days([(7 / 365, a)])["put"] == 0.14
    assert at_days([(20 / 365, a)])["days"] == pytest.approx([20])
    assert at_days([(2 / 365, a)]) is None
    assert at_days([]) is None


def day_of(F_at, minutes):
    """Bars for one day: the forward follows `F_at`, the smile stays fixed, open interest grows 10 a minute."""
    from datetime import datetime, time, date, timedelta
    from engine.options import IST, SECONDS_PER_YEAR

    day = date(2026, 12, 21)                                     # a Monday
    expiries = []
    for when in (date(2026, 12, 22), date(2026, 12, 29)):
        end = datetime.combine(when, time(15, 30), IST)
        books = {(k, right): [] for k in K for right in "CP"}
        for m in minutes:
            closed = datetime.combine(day, time(0), IST) + timedelta(minutes=m + 1)
            T = (end - closed).total_seconds() / SECONDS_PER_YEAR
            F = F_at(m)
            calls, puts = prices(F, T, line(F))
            for i, k in enumerate(K):
                books[k, "C"].append((m, max(float(calls[i]), 0.05), 1000 + 10 * m))     # never below a tick
                books[k, "P"].append((m, max(float(puts[i]), 0.05), 2000 + 20 * m))
        expiries.append({"expiry": when.isoformat(),
                         "contracts": [{"strike": k, "right": r, "bars": b} for (k, r), b in books.items()]})
    return day.isoformat(), expiries


def test_a_day_is_read_at_the_fixed_times():
    minutes = range(9 * 60 + 15, 15 * 60 + 30)
    F = lambda m: 25000.0 + (m - 9 * 60 - 15)
    day, expiries = day_of(F, minutes)
    spot = [(m, F(m) - 10) for m in minutes]
    future = [(m, F(m) + 5) for m in minutes]
    out = readings(day, R, spot, future, expiries)
    rows = out["rows"]
    assert [r["time"] for r in rows][:3] == ["09:20", "09:30", "09:45"]
    assert rows[-1]["time"] == "15:30" and len(rows) == len(TIMES)
    first = rows[0]
    assert first["spot"] == F(9 * 60 + 19) - 10                    # the 9:15 to 9:19 trades only
    assert first["premium"] == pytest.approx(15)
    assert first["skew"] > 0 and first["call_oi"] == 0
    assert first["days"] == [1.26, 8.26]
    last = rows[-1]
    gap = (15 * 60 + 29) - (9 * 60 + 19)
    assert last["call_oi"] == 10 * gap * len(K)                    # nearest expiry only
    assert last["put_oi"] == 20 * gap * len(K)
    assert last["call_oi_contracts"] == len(K)
    assert last["atm"] == pytest.approx(0.12, abs=2e-3)


def test_a_reading_uses_no_bar_that_had_not_closed_and_none_over_five_minutes_old():
    minutes = [*range(9 * 60 + 15, 9 * 60 + 20), 9 * 60 + 20]
    day, expiries = day_of(lambda m: 25000.0, minutes)
    spot = [(9 * 60 + 19, 100.0), (9 * 60 + 20, 999.0)]
    out = readings(day, R, spot, [], expiries)
    rows = {r["time"]: r for r in out["rows"]}
    assert rows["09:20"]["spot"] == 100.0 and rows["09:20"]["premium"] is None
    assert rows["09:30"]["spot"] is None and rows["09:30"]["skew"] is None
    assert rows["09:30"]["call_oi"] is not None                    # open interest stands until it changes


def test_the_late_reading_appears_only_when_options_traded_that_late():
    minutes = range(9 * 60 + 15, 15 * 60 + 45)
    day, expiries = day_of(lambda m: 25000.0, minutes)
    out = readings(day, R, [], [], expiries)
    assert out["rows"][-1]["time"] == "15:45"
    assert out["rows"][-1]["skew"] is not None


def test_the_engine_route_reads_a_day():
    from fastapi.testclient import TestClient
    from main import app

    minutes = range(9 * 60 + 15, 9 * 60 + 40)
    day, expiries = day_of(lambda m: 25000.0, minutes)
    spot = [(m, 24990.0) for m in minutes]
    api = TestClient(app)
    out = api.post("/options/day", json={"day": day, "rate": R, "spot": spot, "future": [], "expiries": expiries})
    assert out.status_code == 200, out.text
    assert out.json()["rows"][0]["skew"] > 0 and out.json()["rows"][0]["spot"] == 24990.0
    bad = api.post("/options/day", json={"day": "2026-02-30", "rate": R, "spot": [], "future": [], "expiries": expiries})
    assert bad.status_code == 422
