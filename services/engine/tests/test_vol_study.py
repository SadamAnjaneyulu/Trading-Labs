from datetime import date, datetime, timedelta, timezone

import numpy as np
import pytest

from engine import vol_study as vs
from engine.backtest import Bars

IST = timezone(timedelta(hours=5, minutes=30))


def bars(days=520, seed=1, per_day=75) -> Bars:
    """A random walk whose daily volatility wanders, so forecasts have something to follow."""
    rng = np.random.default_rng(seed)
    ts, session, dates, o, h, l, c = [], [], [], [], [], [], []
    day, price, level = date(2020, 1, 1), 12000.0, 0.001
    while len(dates) < days:
        day += timedelta(days=1)
        if day.weekday() > 4:
            continue
        level = float(np.clip(level * np.exp(rng.normal(0, 0.15)), 0.0003, 0.004))
        opening = datetime.combine(day, datetime.min.time(), IST) + timedelta(hours=9, minutes=15)
        price *= 1 + rng.normal(0, level * 3)
        for i in range(per_day):
            path = price * np.exp(np.cumsum(rng.normal(0, level / 2, 4)))
            ts.append(int((opening + timedelta(minutes=5 * i)).timestamp() * 1e6))
            session.append(len(dates))
            o.append(price), h.append(max(price, path.max())), l.append(min(price, path.min())), c.append(path[-1])
            price = float(path[-1])
        dates.append(day)
    f = lambda v: np.array(v, dtype=float)
    return Bars(np.array(ts, dtype=np.int64), np.array(session, dtype=np.int32), dates, f(o), f(h), f(l), f(c))


@pytest.fixture(scope="module")
def data():
    b = bars()
    var, closes = vs.daily(b)
    return b, var, closes, vs.forecasts(var, closes)


def test_nothing_uses_the_future(data):
    b, var, closes, fc = data
    k = 400
    first, _ = b.session_bounds()
    changed = Bars(b.ts, b.session, b.session_date, b.o.copy(), b.h.copy(), b.l.copy(), b.c.copy())
    cut = first[k]
    wild = np.exp(np.random.default_rng(9).normal(0, 0.05, b.n - cut))
    for x in (changed.o, changed.h, changed.l, changed.c):
        x[cut:] *= wild
    var2, closes2 = vs.daily(changed)
    fc2 = vs.forecasts(var2, closes2)
    for name in fc:                                  # day k's forecast is made before day k
        np.testing.assert_array_equal(fc[name][:k + 1], fc2[name][:k + 1])
        for rule in vs.RULES:
            np.testing.assert_array_equal(vs.sizes(rule, np.sqrt(fc[name]))[:k + 1], vs.sizes(rule, np.sqrt(fc2[name]))[:k + 1])
    a, z = vs.trade_days(b, "NIFTY"), vs.trade_days(changed, "NIFTY")
    np.testing.assert_array_equal(a["net"][:k], z["net"][:k])
    np.testing.assert_array_equal(a["width"][:k], z["width"][:k])


def test_sizes_follow_the_fixed_rules():
    value = np.r_[np.linspace(1, 2, 100), 0.1, 10.0, 1.5]
    size = vs.sizes("size", value)
    assert np.isnan(size[: vs.LEAST]).all() and size[100] == 2.0 and size[101] == 0.5
    assert vs.sizes("skip calm", value)[100] == 0 and vs.sizes("skip calm", value)[101] == 1
    assert vs.sizes("skip wild", value)[101] == 0 and vs.sizes("skip wild", value)[100] == 1


def test_sharpe_matches_the_app(data):
    b = data[0]
    t = vs.trade_days(b, "NIFTY")
    days = b.session_date
    slots, length = vs.weekday_slots(days)
    money = np.zeros(length)
    money[slots] = t["net"]
    mine = float(vs.sharpes(money / t["capital"], length))
    app = vs.metrics(days, np.ones(len(days)), t["net"], t["traded"], t["capital"], 1)["sharpe"]
    assert mine == pytest.approx(app, rel=1e-9)
    assert float(vs.sharpes(t["net"], length)) == pytest.approx(app, rel=1e-9)


def test_the_control_tells_timing_from_luck():
    rng = np.random.default_rng(3)
    size = np.where(rng.random(600) < 0.33, 0.0, 1.0)
    noise = rng.normal(0, 1, 600)
    lucky = vs.timing({"a": size}, noise, 600, ["a"])["a"]
    knows = vs.timing({"a": size}, noise + 0.5 * size - 0.33, 600, ["a"])["a"]
    assert knows["gain"] > 0 and knows["chance_of_best"] < 0.01
    assert lucky["chance_of_best"] > knows["chance_of_best"]


def test_study_runs_and_counts(data):
    b, _, _, fc = data
    r = vs.study(b, "NIFTY", fc)
    assert set(r["rules"]) == {f"{rule}: {n}" for n in ("HAR", "GARCH", vs.NO_MODEL) for rule in vs.RULES} | {"size: opening range"}
    assert r["tries"] == vs.PRIOR_TRIES["NIFTY"] + 10
    assert r["scored_days"] == r["sessions"] - 311
    assert r["constant"]["after_costs"]["total_trades"] <= r["scored_days"]
    skip = r["rules"]["skip calm: HAR"]
    assert skip["after_costs"]["total_trades"] < r["constant"]["after_costs"]["total_trades"]
    assert sum(x["trades"] for x in r["by_third"]["HAR"]) == r["constant"]["after_costs"]["total_trades"]
    v = vs.verdicts(r, r)
    assert set(v) == {f"{rule}: {n}" for n in vs.FORECASTS for rule in vs.RULES}
    assert vs._clean({"x": float("nan")}) == {"x": None}
