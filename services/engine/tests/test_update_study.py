import numpy as np
import pytest

from engine import day_study as ds
from engine import update_study as us
from test_day_study import changed, days


def vix_for(d):
    return {x: float(v) for x, v in zip(d.dates, 15 + np.random.default_rng(5).normal(0, 1, d.n))}


@pytest.fixture(scope="module")
def data():
    d = days()
    return d, vix_for(d), us.forecasts(d, vix_for(d))


def test_the_times_run_from_0920_to_1500():
    assert [us.clock(k) for k in (us.TIMES[0], us.TIMES[-1])] == ["09:20", "15:00"]


def test_nothing_uses_what_has_not_printed(data):
    d, vix, f = data
    day, bar = 420, 30
    later = {x: (v if x < d.dates[day] else v * 2) for x, v in vix.items()}
    g = us.forecasts(changed(d, day, bar), later)
    for i, k in enumerate(us.TIMES):
        if k <= bar:
            for name in ("kept", "updated"):
                np.testing.assert_allclose(f[name][i, :day + 1], g[name][i, :day + 1], rtol=1e-9)
    assert not np.allclose(f["updated"][-1, day], g["updated"][-1, day])


def flat_days(day_size: np.ndarray, seed: int = 11) -> ds.Days:
    """Random walk days, each as large as day_size says."""
    d = days()
    moves = np.random.default_rng(seed).normal(0, 0.001, (d.n, 75)) * day_size[:, None]
    price = 12000 * np.exp(np.cumsum(moves.ravel())).reshape(d.n, 75)
    before = np.r_[12000, price.ravel()[:-1]].reshape(d.n, 75)
    return ds.Days(d.dates, before, np.maximum(before, price), np.minimum(before, price), price, d.bars)


def test_a_size_that_shows_during_the_day_is_picked_up():
    d = flat_days(np.exp(np.random.default_rng(3).normal(0, 0.6, 480)))     # nothing before the open says how large
    r = us.study(d, vix_for(d))
    assert r["gain"] > 0 and r["luck"] < 0.05
    assert all(row["said"] == row["said"] for t in r["levels"].values() for v in t.values() for row in v["rows"])
    calmer, _, hotter = r["readings"]
    assert calmer["moved_against_915"] < hotter["moved_against_915"]


def test_no_gain_is_found_when_every_day_is_the_same_size():
    same = flat_days(np.ones(480))
    r = us.study(same, vix_for(same))
    assert r["luck"] > 0.05 and abs(r["gain"]) < 0.01


def test_the_pass_rule_needs_every_index_and_both_halves():
    good = {"gain": 0.01, "luck": 0.01, "first_half": 0.01, "second_half": 0.01}
    result = {"NIFTY": good, "BANKNIFTY": good, "SENSEX": good}
    assert us.passes(result)
    assert not us.passes(result | {"SENSEX": good | {"gain": -0.01}})
    assert not us.passes(result | {"NIFTY": good | {"second_half": -0.01}})
    assert not us.passes(result | {"NIFTY": good | {"luck": 0.2}})


def test_the_best_rival_weight_is_chosen_from_earlier_days_only():
    actual = np.ones(200)
    cands = np.stack([np.full(200, 1.0), np.full(200, 2.0)])
    cands[0, 100:] = 5.0                        # the first is right for 100 days, then wrong
    out = us.best_so_far(cands, actual)
    assert np.isnan(out[:ds.LEAST]).all() and out[ds.LEAST] == 1.0
    assert out[100] == 5.0                      # still the past favourite on the day it first goes wrong
    assert out[-1] == 2.0


def test_the_rivals_use_nothing_that_has_not_printed(data):
    d, vix, f = data
    day, bar = 420, 30
    g = us.forecasts(changed(d, day, bar), vix)
    a, b = us.rivals(d, f), us.rivals(changed(d, day, bar), g)
    for i, k in enumerate(us.TIMES):
        if k <= bar:
            for name in ("half", "best"):
                np.testing.assert_allclose(a[name][i, :day + 1], b[name][i, :day + 1], rtol=1e-9)
