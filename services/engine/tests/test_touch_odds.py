import numpy as np
import pytest

from engine import day_study as ds, morning, reel_study as rs, touch_odds

from test_day_study import days


@pytest.fixture(scope="module")
def data():
    d = days(800)
    rng = np.random.default_rng(9)
    vix = {x: float(v) for x, v in zip(d.dates, 15 + rng.normal(0, 1, d.n))}
    c = 18000 * np.exp(np.cumsum(rng.standard_normal(d.n * rs.MINUTES) * 0.0005)).reshape(d.n, rs.MINUTES)
    o = np.r_[c.ravel()[0], c.ravel()[:-1]].reshape(c.shape)
    w = np.abs(rng.standard_normal(c.shape)) * 0.0003
    minutes = rs.Days(d.dates, o, np.maximum(o, c) * (1 + w), np.minimum(o, c) * (1 - w), c, np.ones_like(c))
    return d, vix, minutes


def ask(data, t, frozen=None, minutes=None):
    d, vix, m = data
    today = d.dates[t]
    return morning.card(d, vix, today, d.o[t, 0], frozen or today, minutes or m)


def test_the_counts_are_the_ones_the_passed_test_used(data):
    d, vix, m = data
    t = 700
    rows = ask(data, t)["touch"]
    assert len(rows) == len(rs.HORIZONS) * len(rs.TOUCH_TIMES) * len(rs.TOUCH_K)
    p = morning._prepare(d, vix, d.dates[t], d.o[t, 0], d.dates[t])
    past = m.take(np.arange(m.n) < t)
    v = np.array([p["var"][i] for i in range(t)])
    _, sigma, scaled = rs.touch_scaled(past, v, rs.past_profile(past), 60)
    use = np.flatnonzero(np.isfinite(sigma[:, 0]))
    first = rows[0]
    assert (first["horizon"], first["at"], first["k"]) == ("within 60 minutes", "9:20", 0.5)
    assert first["of"] == len(use)
    assert first["up"] == int((scaled[use, 0, 0] >= 0.5).sum())
    assert first["down"] == int((scaled[use, 0, 1] >= 0.5).sum())


def test_further_levels_are_reached_less_often(data):
    rows = ask(data, 700)["touch"]
    for a, b, c in zip(rows[::3], rows[1::3], rows[2::3]):
        assert a["move"] < b["move"] < c["move"]
        assert a["up"] >= b["up"] >= c["up"] and a["down"] >= b["down"] >= c["down"]


def test_today_and_held_back_minutes_are_never_counted(data):
    d, vix, m = data
    lock = d.dates[650]
    wild = rs.Days(m.dates, m.o, m.h.copy(), m.l.copy(), m.c, m.v)
    wild.h[650:] *= 1.05
    wild.l[650:] *= 0.95
    assert ask(data, 780, frozen=lock, minutes=wild)["touch"] == ask(data, 780, frozen=lock)["touch"]
    assert ask(data, 700, minutes=wild.take(np.arange(m.n) < 700))["touch"][0]["of"] == ask(data, 700)["touch"][0]["of"]


def test_too_few_minute_days_leave_the_card_and_say_why(data):
    d, vix, m = data
    out = ask(data, 700, minutes=m.take(np.arange(m.n) < 50))
    assert "touch" not in out and "past sessions" in out["touch_error"]
    assert out["levels"]


@pytest.mark.parametrize("missing", [None, 400])     # 400: a day with minute bars that the forecast's bars lack
def test_the_rows_are_what_the_passed_test_would_say_for_today(data, missing):
    """Worked out the way reel_study.touch scores day t, with today's bars present but never read for its odds."""
    d, vix, m = data
    t = 700
    keep = np.arange(d.n) != missing
    d = ds.Days([x for x, k in zip(d.dates, keep) if k], *(x[keep] for x in (d.o, d.h, d.l, d.c, d.bars)))
    today = m.dates[t]
    rows = morning.card(d, vix, today, d.o[d.dates.index(today), 0], today, m.take(np.arange(m.n) < t))["touch"]

    upto = morning._until(d, m.dates[t + 1])
    var = ds.morning(upto, ds.shape(upto), np.array([vix[x] for x in upto.dates]))["model"]
    var = dict(zip(upto.dates, var))
    full = m.take(np.arange(m.n) <= t)
    v = np.array([var.get(x, np.nan) for x in full.dates])
    profile = rs.past_profile(full)
    want = []
    for span in rs.HORIZONS.values():
        _, sigma, scaled = rs.touch_scaled(full, v, profile, span)
        past = np.flatnonzero(np.isfinite(sigma[:t, 0]))
        for j in range(len(rs.TOUCH_TIMES)):
            for k in rs.TOUCH_K:
                want.append((k * sigma[t, j], int((scaled[past, j, 0] >= k).sum()),
                             int((scaled[past, j, 1] >= k).sum()), len(past)))
    assert [r["move"] for r in rows] == pytest.approx([w[0] for w in want], rel=1e-9)
    assert [(r["up"], r["down"], r["of"]) for r in rows] == [w[1:] for w in want]
