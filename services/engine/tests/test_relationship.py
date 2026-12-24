from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine.backtest import BacktestError, Bars
from engine.deepstats import day_stats
from engine.relationship import relationship


def series(closes, sessions=1, per=None, skip=0):
    per = per or len(closes) // sessions
    n = per * sessions
    c = np.asarray(closes[:n], float)
    ts = np.array([int((datetime(2024, 1, 1, 4, tzinfo=timezone.utc) + timedelta(days=i // per, minutes=5 * (i % per))).timestamp() * 1e6) for i in range(n)])
    s = (np.arange(n) // per).astype(np.int32)
    return Bars(ts[skip:], s[skip:], [date(2024, 1, 1) + timedelta(days=i) for i in range(sessions)], c[skip:], c[skip:] + 1, c[skip:] - 1, c[skip:])


def walk(seed, n):
    return 100 * np.exp(np.cumsum(np.random.default_rng(seed).normal(0, 0.001, n)))


def test_a_series_that_copies_another_one_bar_later_is_found_at_lag_one():
    b = walk(1, 401)
    a = series(b[:400], sessions=4)        # a is b one bar late
    lead = series(b[1:], sessions=4)
    r = relationship(a, lead, daily=False, max_lag=3, share=None)
    best = max(r["lags"], key=lambda x: abs(x["corr"]))
    assert best["lag"] == 1 and best["corr"] > 0.99 and best["p_adjusted"] < 0.001
    assert best["first_half"] > 0.99 and best["second_half"] > 0.99
    assert r["returns"] == 4 * 99 and r["tests"] == 7


def test_beta_shared_bars_and_the_unread_newest_part():
    base = walk(2, 500)
    a, b = series(base ** 2 / 100, sessions=10), series(base, sessions=10, skip=7)
    r = relationship(a, b, daily=False, max_lag=1, share=None)
    assert r["beta"] == pytest.approx(2.0, abs=1e-6) and r["corr"] == pytest.approx(1.0, abs=1e-6)
    cut = relationship(a, b, daily=False, max_lag=1, share=0.7)
    assert cut["sessions"] == 7 and cut["last_session"] == "2024-01-07"
    with pytest.raises(BacktestError):
        relationship(series(base[:20]), series(base[:20]), daily=False, max_lag=1, share=None)


def test_day_stats_count_gaps_and_fills():
    # Three sessions of two bars: up gap that fills, then down gap that does not.
    o = np.array([100, 100, 110, 110, 90, 90], float)
    b = Bars(np.arange(6), np.array([0, 0, 1, 1, 2, 2], np.int32), [date(2024, 1, d) for d in (1, 2, 3)],
             o, o + 1, np.array([99, 99, 99, 109, 89, 89], float), o)
    r = day_stats(b)
    assert r["range_pct_mean"] == pytest.approx(sum((max(b.h[i:j + 1]) - min(b.l[i:j + 1])) / b.o[i] * 100 for i, j in zip(*b.session_bounds())) / 3)
    assert r["sessions"] == 3 and r["gap_fill_share"] == pytest.approx(0.5) and r["up_day_share"] == pytest.approx(0.5)
