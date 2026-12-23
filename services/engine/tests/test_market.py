"""Alpha and beta: recovered from a strategy built with known values."""
import math
from datetime import date, timedelta

import numpy as np

from engine.market import MIN_SESSIONS, market_fit
from engine.trades import Trade

CAPITAL = 100_000


def series(n, seed=1):
    rng = np.random.default_rng(seed)
    days = [date(2024, 1, 1) + timedelta(days=i) for i in range(n)]
    closes = 100 * np.cumprod(1 + rng.normal(0, 0.01, n))
    return days, closes, closes[1:] / closes[:-1] - 1, rng


def trades(days, returns):
    return [Trade(d, "", float(r) * CAPITAL) for d, r in zip(days[1:], returns)]


def test_known_alpha_and_beta_come_back():
    days, closes, market, rng = series(2000)
    made = 0.0004 + 0.5 * market + rng.normal(0, 0.002, len(market))
    f = market_fit(trades(days, made), days, closes, CAPITAL, 252)
    assert math.isclose(f["beta"], 0.5, abs_tol=0.02)
    assert math.isclose(f["alpha_pct"], 0.0004 * 252 * 100, abs_tol=3) and f["alpha_t"] > 5
    assert f["sessions"] == 1999


def test_riding_the_market_is_beta_and_no_alpha():
    days, closes, market, _ = series(500)
    f = market_fit(trades(days, 2 * market), days, closes, CAPITAL, 252)
    assert math.isclose(f["beta"], 2, rel_tol=1e-9) and abs(f["alpha_pct"]) < 1e-9 and f["alpha_t"] is None


def test_noise_alone_is_rarely_called_alpha():
    hits = 0
    for seed in range(400):
        days, closes, _, rng = series(250, seed)
        f = market_fit(trades(days, rng.normal(0, 0.005, 249)), days, closes, CAPITAL, 252)
        hits += abs(f["alpha_t"]) > 1.96
    assert hits / 400 < 0.09  # 5 in 100 by design


def test_too_little_to_fit_gives_nothing():
    days, closes, market, _ = series(MIN_SESSIONS)
    assert market_fit(trades(days, market), days, closes, CAPITAL, 252) is None
    days, closes, _, _ = series(100)
    assert market_fit([], days, closes, CAPITAL, 252) is None
    assert market_fit(trades(days, np.full(99, 0.001)), days, np.full(100, 100.0), CAPITAL, 252) is None
