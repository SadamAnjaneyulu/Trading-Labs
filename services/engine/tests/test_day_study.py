from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import day_study as ds


def days(n=480, seed=2) -> ds.Days:
    """Random walk days whose size wanders, so there is volatility to forecast and no trend to find."""
    rng = np.random.default_rng(seed)
    dates, d = [], date(2020, 1, 1)
    while len(dates) < n:
        d += timedelta(days=1)
        if d.weekday() < 5:
            dates.append(d)
    level = 0.001 * np.exp(np.clip(np.cumsum(rng.normal(0, 0.12, n)), -1, 1))
    o, h, l, c = (np.zeros((n, 75)) for _ in range(4))
    price = 12000.0
    for i in range(n):
        price *= np.exp(rng.normal(0, 3 * level[i]))
        for j in range(75):
            path = price * np.exp(np.cumsum(rng.normal(0, level[i] / 2, 4)))
            o[i, j], h[i, j], l[i, j], c[i, j] = price, max(price, path.max()), min(price, path.min()), path[-1]
            price = path[-1]
    return ds.Days(dates, o, h, l, c, np.full(n, 75))


@pytest.fixture(scope="module")
def data():
    d = days()
    vix = {x: float(v) for x, v in zip(d.dates, 15 + np.random.default_rng(5).normal(0, 1, d.n))}
    return d, vix, ds.predict(d, vix)


def changed(d: ds.Days, day: int, bar: int) -> ds.Days:
    """The same days with everything from that bar of that day onwards replaced, except the day's open."""
    wild = np.exp(np.random.default_rng(9).normal(0, 0.03, (d.n, 75)))
    wild[:day] = 1
    wild[day, :bar] = 1
    open_ = d.o * wild
    open_[day, 0] = d.o[day, 0]
    return ds.Days(d.dates, open_, d.h * wild, d.l * wild, d.c * wild, d.bars)


@pytest.mark.parametrize("label", list(ds.TIMES))
def test_nothing_uses_what_has_not_printed(data, label):
    d, vix, p = data
    day, bar = 420, ds.TIMES[label]
    later = {x: (v if x < d.dates[day] else v * 2) for x, v in vix.items()}      # today's VIX close is not known either
    q = ds.predict(changed(d, day, bar), later)
    names = [k for k in p["chances"] if k.startswith(label)]
    assert names
    for k in names:
        np.testing.assert_allclose(p["chances"][k][:day + 1], q["chances"][k][:day + 1], rtol=1e-9)
    np.testing.assert_allclose(p["variance"][label][:day + 1], q["variance"][label][:day + 1], rtol=1e-9)
    assert not np.allclose(p["variance"][label][day + 2:], q["variance"][label][day + 2:])


def test_the_labels_say_what_they_claim():
    d = days(3)
    d.o[0], d.c[0] = 100.0, 100.0
    d.h[0], d.l[0] = 101.0, 99.0
    d.c[0, -1] = 101.0                                   # half the range away from the open: a trend day
    d.c[1, -1] = d.o[1, 0]
    s = ds.shape(d)
    assert s["09:15"]["eff"][0] == pytest.approx(0.5) and s["09:15"]["eff"][1] == pytest.approx(0)


def test_chances_from_noise_are_not_called_useful(data):
    d, vix, p = data
    r = ds.study(d, vix)
    assert r["scored_days"] > 80
    assert not r["calls"]["09:15 day"]["useful"] and not r["calls"]["09:15 strong"]["useful"]
    within = {x["event"]: x for x in r["levels"]["09:15"]["rows"]}
    assert 0.55 < within["close within 1 sd"]["happened"] < 0.85
    assert within["close within 2 sd"]["happened"] > 0.88
    assert sum(x["days"] for x in r["by_size_call"]) <= r["scored_days"]


def test_a_chance_that_knows_something_is_found():
    rng = np.random.default_rng(1)
    x = rng.normal(0, 1, 900)
    y = rng.random(900) < 1 / (1 + np.exp(-1.5 * x))
    p = ds.walk_chance(x[:, None], y)
    got = ds.score_call(p, y, ds.past_share(y, np.ones(900, bool)), np.ones(900, bool))
    assert got["useful"] and got["auc"] > 0.7
    assert got["calls"]["trend call"]["trended"] > got["calls"]["range call"]["trended"]


def test_a_missing_minute_never_moves_a_later_price_earlier():
    def day(on, skip):
        opened = datetime(on.year, on.month, on.day, 3, 45, tzinfo=timezone.utc)          # 09:15 in India
        return [(opened + timedelta(minutes=m), on, 100.0 + m) for m in range(375) if m not in skip]

    gap, late = date(2020, 1, 2), date(2020, 1, 3)
    rows = day(gap, set(range(5, 10))) + day(late, {0})             # the second day opens at 09:16
    price = [r[2] for r in rows]
    d = ds.to_days(pa.table({"ts": pa.array([r[0] for r in rows], pa.timestamp("us", tz="UTC")),
                             "session_date": pa.array([r[1] for r in rows]),
                             "open": price, "high": price, "low": price, "close": price}))
    assert d.dates == [gap] and d.filled == 1                       # no 09:15 minute: left out
    assert d.c[0, 0] == 104 and d.c[0, 1] == 104                    # 09:20 has nothing: the last price, held
    assert d.o[0, 2] == 110 and d.c[0, 2] == 114 and d.bars[0] == 75
