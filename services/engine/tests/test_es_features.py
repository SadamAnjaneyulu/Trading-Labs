import numpy as np
import pytest

pytest.importorskip("sklearn")

from engine.es_features import features
from engine.us_execution import candidates


def _source(n=64, price=100.0):
    days = np.datetime64("2024-01-01") + np.arange(n)
    open_ = np.full((n, 390), price)
    close = open_.copy()
    close[:, 29] = price + 2
    high = np.maximum(open_ + 1, close)
    low = np.minimum(open_ - 1, close)
    volume = np.full_like(open_, 4.0)
    night_high = np.full(n, price + 2)
    night_low = np.full(n, price - 8)
    prior = np.stack((np.full(n, price - 1), night_high.copy(), night_low.copy()))
    return days, (open_, high, low, close, volume), night_high, night_low, prior


def _subset(source, rows):
    days, full, night_high, night_low, prior = source
    return (
        days[rows],
        tuple(col[rows] for col in full),
        night_high[rows],
        night_low[rows],
        prior[:, rows],
    )


def test_base_keeps_unfiltered_signals_and_legacy_matches_candidates():
    es = _source()
    days, full, night_high, night_low, prior = es
    _, high, low, close, volume = full
    volume[61] = 1
    prior[1:, 62] = [101.0, 99.0]
    prior[1:, 63] = [108.0, 98.0]
    close[63, 33] = low[63, 33] = 98.0
    result = features(es, _source(price=1000.0))
    valid, rules = candidates(full, night_high, night_low, prior)
    legacy_side, legacy_entry, legacy_end = rules["prior_high_active"]
    legacy = valid & (legacy_side != 0)

    np.testing.assert_array_equal(result["days"], days)
    np.testing.assert_array_equal(result["valid"], valid)
    np.testing.assert_array_equal(result["legacy"], legacy)
    np.testing.assert_array_equal(result["side"][legacy], legacy_side[legacy])
    np.testing.assert_array_equal(result["entry"][legacy], legacy_entry[legacy] + 1)
    np.testing.assert_array_equal(result["end"][legacy], legacy_end[legacy])
    assert result["side"][[0, 60, 61, 62, 63]].tolist() == [1, 1, 1, 0, -1]
    assert result["legacy"][[0, 60, 61, 62, 63]].tolist() == [
        False,
        True,
        False,
        False,
        True,
    ]
    assert result["overnight"][[60, 61, 62, 63]].tolist() == [True, True, False, False]
    assert result["entry"][63] == 35
    assert result["end"][63] - result["entry"][63] + 1 == 59
    assert np.isnan(result["adr"][:20]).all()
    assert result["adr"][20] == 3.0
    assert np.isfinite(result["x"]).all()
    assert np.isfinite(result["xn"]).all()


def test_no_feature_reads_the_delay_minute_or_any_later_bar():
    es = _source()
    nq = _source(price=1000.0)
    baseline = features(es, nq)
    day = 60
    first_future_minute = baseline["entry"][day] - 1
    for _, (open_, high, low, close, volume), _, _, _ in (es, nq):
        open_[day, first_future_minute:] += 25
        high[day, first_future_minute:] += 50
        low[day, first_future_minute:] -= 50
        close[day, first_future_minute:] += 25
        volume[day, first_future_minute:] *= 100
    mutated = features(es, nq)
    for key in baseline:
        np.testing.assert_array_equal(baseline[key][: day + 1], mutated[key][: day + 1])


def test_cross_features_align_by_date_and_leave_missing_dates_neutral():
    es = _source(n=8)
    nq = _source(n=8, price=1000.0)
    _, (_, _, low, close, _), _, _, _ = nq
    close[3, 29] = low[3, 29] = 998.0
    close[6, 29] = 1000.5
    result = features(es, _subset(nq, [3, 5, 6]))

    assert result["matched"].tolist() == [
        False,
        False,
        False,
        True,
        False,
        True,
        True,
        False,
    ]
    assert result["nq_ok"].tolist() == [
        False,
        False,
        False,
        False,
        False,
        True,
        True,
        False,
    ]
    assert result["nq_break"].tolist() == [
        False,
        False,
        False,
        False,
        False,
        True,
        False,
        False,
    ]
    assert (result["xn"][~result["matched"]] == 0).all()
    assert not result["valid"].any()
    np.testing.assert_array_equal(result["side"], np.ones(8, dtype=int))


def test_true_overnight_anchor_follows_the_night_range():
    es = _source()
    es[2][61] = 110.0
    es[3][61] = 98.0
    f = features(es, es, night_only=True)
    assert f["side"][61] == 0
    assert features(es, es)["side"][61] == 1
    assert f["legacy"][60]
