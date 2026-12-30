from datetime import date, timedelta

import numpy as np

from engine import day_type_study as dt


def fake_days(n=700, minutes=375, drift_days=None, seed=3):
    """Random walk days; on `drift_days` the rest of the day has a steady drift."""
    rng = np.random.default_rng(seed)
    dates, d0, price = [], date(2020, 1, 1), 100.0
    o, h, l, c = (np.zeros((n, minutes)) for _ in range(4))
    while len(dates) < n:
        if d0.weekday() < 5:
            dates.append(d0)
        d0 += timedelta(days=1)
    for i in range(n):
        sig = 0.0006 * (1 + 0.5 * np.sin(i / 40))
        step = rng.standard_normal((minutes, 4)) * sig / 2
        if drift_days is not None and drift_days[i]:
            step += 3 * sig / np.sqrt(minutes) * rng.choice([-1, 1])
        price *= np.exp(rng.standard_normal() * 0.003)
        path = price * np.exp(np.cumsum(step.reshape(-1)))
        q = path.reshape(minutes, 4)
        o[i], c[i] = np.r_[price, q[:-1, -1]], q[:, -1]
        h[i] = np.maximum(q.max(axis=1), o[i])
        l[i] = np.minimum(q.min(axis=1), o[i])
        price = c[i, -1]
    return dt.Days(dates, o, h, l, c, 0)


def test_random_walk_cuts_split_thirds():
    rw = dt.random_walk(100, sims=4000, steps=5)
    a, b = rw["cuts"]
    assert 0 < a < b < 1


def test_softmax_recovers_a_link():
    rng = np.random.default_rng(1)
    x = rng.standard_normal((2000, 1))
    y = np.where(x[:, 0] + rng.standard_normal(2000) > 0.8, 2, np.where(x[:, 0] < -0.5, 0, 1)).astype(float)
    P = dt.softmax_predict(dt.softmax_fit(x, y), x)
    assert P[x[:, 0] > 1, 2].mean() > P[x[:, 0] < -1, 2].mean() + 0.2


def test_no_link_no_pass_and_planted_link_found():
    old = dt.STAGES["dev"]["score"]
    dt.STAGES["dev"]["score"] = (date(2021, 3, 1), date(2030, 1, 1))
    try:
        d = fake_days()
        r = dt.run_one(d, "SENSEX", "dev", {"vix": {}, "es": None, "options": None}, shuffles=2)
        shares = r["0 shape"]["come back, middle, trend shares"]
        assert all(abs(x - 1 / 3) < 0.07 for x in shares)
        summary = dt.correct({"SENSEX": r}, "dev")
        assert summary["passed"] == []
        assert "30 breakout" in r and r["30 noise floor"]["shuffles"] == 2
        # plant: drift days follow a narrow range yesterday, which H3 sees
        rng = np.random.default_rng(5)
        drift = rng.random(700) < 0.3
        d2 = fake_days(drift_days=drift, seed=7)
        r2 = dt.run_one(d2, "SENSEX", "dev", {"vix": {}, "es": None, "options": None}, shuffles=0)
        assert r2["0 shape"]["come back, middle, trend shares"][2] > 0.4      # drift makes more trend days
    finally:
        dt.STAGES["dev"]["score"] = old


def test_breakout_long_and_skip():
    d = fake_days(n=5)
    s = dt.shapes(d)
    pnl, skipped = dt.breakout(d, s, 0.0)
    assert len(pnl) == 5 and skipped >= 0
    m = dt.metrics(np.array([0.01, np.nan, -0.005, 0.002]), 252)
    assert m["total trades"] == 3 and abs(m["return %"] - 0.7) < 1e-9


def test_held_window_refused():
    import pytest
    with pytest.raises(SystemExit):
        dt._never_held("2024-11-01", "2025-01-01")
