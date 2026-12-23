import numpy as np
import pytest

from engine import day_study as ds
from engine import desk15_study as desk
from engine import next15_study as nx
from test_day_study import changed, days


def vix_for(d):
    return {x: float(v) for x, v in zip(d.dates, 15 + np.random.default_rng(5).normal(0, 1, d.n))}


def beside(d, seed=7):
    """A future, India VIX and another index that sit alongside the days."""
    rng = np.random.default_rng(seed)
    shape = (d.n, 75)
    volume = rng.lognormal(8, 0.4, shape)
    fut = {"close": d.c * np.exp(rng.normal(0.001, 0.0002, shape)), "volume": volume,
           "signed": volume * rng.uniform(-1, 1, shape), "oi": 1e6 * np.exp(np.cumsum(rng.normal(0, 1e-3, shape), axis=1))}
    return fut, 15 * np.exp(np.cumsum(rng.normal(0, 1e-3, shape), axis=1)), days(d.n, seed=seed + 1)


@pytest.fixture(scope="module")
def data():
    d = days()
    fut, vix, other = beside(d)
    return d, vix_for(d), fut, vix, other, desk.desk_table(d, vix_for(d), fut, vix, other)


def test_nothing_known_at_a_time_uses_what_had_not_printed(data):
    d, vix_by_day, fut, vix, other, t = data
    day, bar = 420, 30
    wild = np.ones((d.n, 75))
    wild[day, bar:] = 1.3
    wild[day + 1:] = 1.3
    later = desk.desk_table(changed(d, day, bar), vix_by_day, {k: v * wild for k, v in fut.items()}, vix * wild,
                            changed(other, day, bar))
    for i, k in enumerate(nx.TIMES):
        if k <= bar:
            for name in ("calls", "X", "Z"):
                np.testing.assert_allclose(t[name][:day + 1, i], later[name][:day + 1, i], rtol=1e-9)
            for name in ("usual", "recent", "today"):
                np.testing.assert_allclose(t[name][:day + 1, i], later[name][:day + 1, i], rtol=1e-9)


def test_flow_that_leads_price_is_found_and_noise_adds_nothing(data):
    d, vix_by_day, fut, vix, other, t = data
    base = nx.table(d, vix_by_day)
    y = base["y"]["up"]
    both = np.concatenate([base["X"], t["calls"]], axis=2)
    r = desk.compare((nx.walk(base["X"], y) - y) ** 2, (nx.walk(both, y) - y) ** 2)
    assert r["gain"] < 0.001

    lead = dict(fut)
    moves = np.diff(np.log(np.column_stack([d.o[:, 0], d.c])), axis=1)
    lead["signed"] = fut["volume"] * np.sign(np.column_stack([moves[:, 1:], np.zeros(d.n)]))   # the next bar's way
    t = desk.desk_table(d, vix_by_day, lead, vix, other)
    both = np.concatenate([base["X"], t["calls"]], axis=2)
    r = desk.compare((nx.walk(base["X"], y) - y) ** 2, (nx.walk(both, y) - y) ** 2)
    assert r["gain"] > 0.01 and r["luck"] < 0.001


def test_the_nearest_expiry_that_has_the_day_is_the_front():
    d = days(5)
    slot = lambda x: {k: np.full(75, float(x)) for k in desk.FUTURE_FIELDS}
    near, far = d.dates[2], d.dates[4]
    contracts = {far: {day: slot(2) for day in d.dates}, near: {day: slot(1) for day in d.dates[:3]}}
    out = desk.front(contracts, d.dates)
    assert list(out["close"][:, 0]) == [1, 1, 1, 2, 2]


def test_desk_replaces_price_only_when_it_beats_it_everywhere():
    good = {"days": 500, "gain": 0.01, "luck": 0.001, "first_half": 0.01, "second_half": 0.01}
    bad = good | {"gain": -0.01}
    one = {"up": {"desk_over_base": good, "desk_over_price": good}, "late up": {"desk_over_base": good, "desk_over_price": good},
           "directional": {"desk_over_base": bad},
           "size": {"price_over_recent": good, "price_over_day": good, "desk_over_price": bad}}
    result = {s: one for s in ("NIFTY", "BANKNIFTY", "SENSEX")}
    assert desk.use(result) == {"size": "price", "up": "desk", "directional": None}
    worse = one | {"size": one["size"] | {"price_over_day": bad}, "late up": {"desk_over_base": good, "desk_over_price": bad}}
    assert desk.use(result | {"SENSEX": worse}) == {"size": None, "up": "price", "directional": None}
    absent = one | {"up": {"desk_over_base": {"days": 0}, "desk_over_price": {"days": 0}}}
    assert desk.use(result | {"SENSEX": absent})["up"] == "desk"
    assert desk.use(result | {"NIFTY": absent})["up"] == "price"
    empty = np.full((3, len(nx.TIMES)), np.nan)
    assert desk.compare(empty, empty) == {"days": 0}
