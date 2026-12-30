"""The market shift study on small made-up days, against figures worked out by hand."""
import json
from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

from engine import market_shift as ms
from engine.lake import Lake

from test_instrument_profile import IST, NY, bars

OPEN, CLOSE = ms.WINDOW["india"]


def minutes_of(day, closes):
    n = len(closes)
    o = np.r_[closes[0], closes[:-1]]
    return pd.DataFrame({"day": [day] * n, "min": OPEN + np.arange(n), "open": o, "high": np.maximum(o, closes),
                         "low": np.minimum(o, closes), "close": closes})


def one_day(closes):
    day = date(2025, 1, 6)
    d = pd.DataFrame({"prev": [100.0], "gap": [-0.5]}, index=[day])
    return ms.day_features(minutes_of(day, closes), d, OPEN, CLOSE).iloc[0]


def test_a_straight_climb_is_one_way():
    f = one_day(100 * np.exp(np.arange(360) * 1e-5))
    assert f["er"] == pytest.approx(1.0)
    assert f["hour"] == 100
    # equal steps: a 30 minute return is six 5 minute returns, so its square is 36 times one and there are a sixth as many
    assert f["sq30"] / f["sq5"] == pytest.approx(6.0, rel=0.02)
    assert f["gap"] == 0.5


def test_swings_that_come_back_read_below_one():
    # up for 5 minutes, down for 5 minutes: every 30 minute bucket ends where it began
    step = np.tile(np.r_[np.full(5, 1e-4), np.full(5, -1e-4)], 36)
    f = one_day(100 * np.exp(np.cumsum(step)))
    assert f["sq30"] / f["sq5"] < 0.01
    assert f["er"] < 0.01


def features(days, rng_of):
    t = pd.DataFrame({"range": [rng_of(d) for d in days]}, index=days)
    for name in ms.MEASURES[1:]:
        t[name] = 1.0
    for name in ("sq1", "sq5", "sq30"):
        t[name] = 1.0
    t["move"] = 0.1
    return t


DAYS = [d for d in (date(2024, 1, 1) + timedelta(days=n) for n in range(728)) if d.weekday() < 5]


def test_a_calm_weekday_and_a_wider_period_are_found():
    rng = np.random.default_rng(0)
    noise = dict(zip(DAYS, rng.normal(0, 0.05, len(DAYS))))
    x = features(DAYS, lambda d: 1.0 - 0.3 * (d.weekday() == 0) + 0.5 * (d >= ms.SPLIT) + noise[d])
    assert ms.weekday_luck(x, "range", shuffles=500)["Mon"] < 0.01
    assert ms.period_luck(x, "range", shuffles=500) < 0.01
    flat = features(DAYS, lambda d: 1.0 + noise[d])
    assert ms.period_luck(flat, "range", shuffles=500) > 0.05
    assert ms.recent(x)["range"]["percentile"] > 40


def test_ratios_pool_the_squares():
    x = features(DAYS[:2], lambda d: 1.0)
    x["sq5"], x["sq30"] = [1.0, 3.0], [2.0, 1.0]
    assert ms.figure(x, "vr30") == pytest.approx(3 / 4)


def test_end_to_end_prints_no_price(tmp_path):
    lake = Lake(str(tmp_path))
    days = [d for d in (date(2024, 10, 1) + timedelta(days=n) for n in range(200)) if d.weekday() < 5]
    wave = lambda i: 1234.5 + (i % 7)
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"), ("nse", "INDIAVIX")):
        lake.write_bars(bars(days, IST, 9, 15, 375, wave), market, symbol, "1m")
    for symbol in ("ES", "ES_RAW", "NQ", "NQ_RAW"):
        lake.write_bars(bars(days, NY, 9, 30, 390, wave), "cme", symbol, "1m")
    out = ms.run(lake, log=lambda *a, **k: None)
    nifty = out["instruments"]["NIFTY"]
    assert set(nifty["periods"]) == {"2023_24", "2025_26"}
    assert nifty["periods"]["2023_24"]["days"] > 0 and nifty["periods"]["2025_26"]["days"] > 0
    assert nifty["straddle_2025_26"]["note"]
    assert set(out["instruments"]) == {"NIFTY", "BANKNIFTY", "SENSEX", "ES", "NQ"}
    assert "1234" not in json.dumps(out)
