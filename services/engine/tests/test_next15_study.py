import numpy as np
import pytest

from engine import day_study as ds
from engine import next15_study as nx
from test_day_study import changed, days


def vix_for(d):
    return {x: float(v) for x, v in zip(d.dates, 15 + np.random.default_rng(5).normal(0, 1, d.n))}


@pytest.fixture(scope="module")
def data():
    d = days()
    return d, vix_for(d), nx.table(d, vix_for(d))


def test_nothing_known_at_a_time_uses_what_had_not_printed(data):
    d, vix, t = data
    day, bar = 420, 30
    g = nx.table(changed(d, day, bar), vix)
    for i, k in enumerate(nx.TIMES):
        if k <= bar:
            np.testing.assert_allclose(t["X"][:day + 1, i], g["X"][:day + 1, i], rtol=1e-9)
            for q in nx.QUESTIONS:
                np.testing.assert_allclose(t["base"][q][:day + 1, i], g["base"][q][:day + 1, i], rtol=1e-9)
    p = nx.walk(t["X"], t["y"]["up"])
    r = nx.walk(g["X"], g["y"]["up"])
    np.testing.assert_allclose(p[:day, :], r[:day, :], rtol=1e-9)
    np.testing.assert_allclose(p[day, : nx.TIMES.index(bar) + 1], r[day, : nx.TIMES.index(bar) + 1], rtol=1e-9)


def test_a_random_walk_gives_no_direction_and_a_carried_move_is_found(data):
    d, vix, t = data
    r = nx.score(nx.walk(t["X"], t["y"]["up"]), t["y"]["up"], t["base"]["up"])
    assert r["luck"] > 0.025 and r["gain"] < 0.001

    rng = np.random.default_rng(4)
    moves = rng.normal(0, 0.001, (d.n, 75))
    for j in range(1, 75):
        moves[:, j] += 0.4 * moves[:, j - 1]                    # each bar carries part of the one before
    price = 12000 * np.exp(np.cumsum(moves.ravel())).reshape(d.n, 75)
    before = np.r_[12000, price.ravel()[:-1]].reshape(d.n, 75)
    m = ds.Days(d.dates, before, np.maximum(before, price), np.minimum(before, price), price, d.bars)
    t = nx.table(m, vix_for(m))
    r = nx.score(nx.walk(t["X"], t["y"]["up"]), t["y"]["up"], t["base"]["up"])
    assert r["gain"] > 0.005 and r["luck"] < 0.001
    assert r["highest_tenth"]["happened"] > 0.6 > 0.4 > r["lowest_tenth"]["happened"]


def test_a_pass_needs_every_index_and_both_halves():
    good = {"gain": 0.01, "luck": 0.01, "first_half": 0.01, "second_half": 0.01}
    result = {s: {"up": good} for s in ("NIFTY", "BANKNIFTY", "SENSEX")}
    assert nx.passes(result, "up")
    assert not nx.passes(result | {"SENSEX": {"up": good | {"gain": -0.01}}}, "up")
    assert not nx.passes(result | {"NIFTY": {"up": good | {"luck": 0.04}}}, "up")
    assert not nx.passes(result | {"NIFTY": {"up": good | {"first_half": -0.01}}}, "up")


def test_a_later_start_moves_the_outcome_and_not_what_was_known(data):
    d, vix, t = data
    late = nx.table(d, vix, delay=1)
    np.testing.assert_allclose(late["X"], t["X"], rtol=1e-12)
    np.testing.assert_array_equal(late["y"]["up"][:, 0], t["y"]["up"][:, 1])
