from datetime import timedelta

import numpy as np
import pytest

from engine import day_study as ds
from engine import morning
from engine import update_study as us

from test_day_study import days


@pytest.fixture(scope="module")
def data():
    d = days(800)
    vix = {x: float(v) for x, v in zip(d.dates, 15 + np.random.default_rng(5).normal(0, 1, d.n))}
    return d, vix


def ask(d, vix, t, frozen=None, open_=None):
    today = d.dates[t]
    return morning.card(d, vix, today, open_ or d.o[t, 0], frozen or today)


def test_the_card_says_what_the_study_said_that_morning(data):
    d, vix = data
    t = 700
    s = ds.shape(d)
    m = ds.morning(d, s, np.array([vix[x] for x in d.dates]))
    scale = ds.past_scale(np.log(s["close"] / s["open"]) / np.sqrt(m["model"]))
    assert ask(d, vix, t)["sd"] == pytest.approx(np.expm1(scale[t] * np.sqrt(m["model"][t])), rel=1e-9)


def test_today_and_later_are_never_read(data):
    d, vix = data
    t = 700
    wild = ds.Days(d.dates, d.o.copy(), d.h.copy(), d.l.copy(), d.c.copy(), d.bars)
    for k in (wild.o, wild.h, wild.l, wild.c):
        k[t:] *= 1.5
    later = {x: (v if x < d.dates[t] else v * 3) for x, v in vix.items()}
    assert ask(d, vix, t, open_=d.o[t, 0]) == ask(wild, later, t, open_=d.o[t, 0])


def test_held_back_days_are_inputs_only(data):
    d, vix = data
    t, lock = 780, d.dates[650]
    a = ask(d, vix, t, frozen=lock)
    # A held back day's high and low feed nothing, so changing them changes nothing at all.
    wild = ds.Days(d.dates, d.o, d.h.copy(), d.l.copy(), d.c, d.bars)
    wild.h[650:t] *= 1.1
    wild.l[650:t] *= 0.9
    assert ask(wild, vix, t, frozen=lock) == a
    assert a["fitted_to"] == d.dates[649].isoformat()
    # The counts are the same as they were on the day the hold began, whatever day it is now.
    b = ask(d, vix, 650, frozen=lock)
    assert [(x["reached"], x["of"]) for x in a["levels"]] == [(x["reached"], x["of"]) for x in b["levels"]]


def test_levels_and_refusals(data):
    d, vix = data
    r = ask(d, vix, 700)
    prices = [x["price"] for x in r["levels"]]
    assert prices == sorted(prices, reverse=True) and prices[1] > r["open"] > prices[2]
    assert r["size"]["label"] in morning.SIZES and not r["stale"]
    with pytest.raises(ValueError, match="Check it"):
        ask(d, vix, 700, open_=d.o[700, 0] * 2)
    with pytest.raises(ValueError, match="Download newer data"):
        morning.card(d, vix, d.dates[-1] + timedelta(days=30), d.o[-1, 0], d.dates[-1])
    with pytest.raises(ValueError, match="India VIX is not stored"):
        ask(d, {k: v for k, v in vix.items() if k != d.dates[699]}, 700)
    with pytest.raises(ValueError, match="needs 500"):
        ask(d, vix, 400)


def minutes_of(d, t, bars):
    """Today's first 5 minute bars as minute bars: the first and last minute of each."""
    out = []
    for j in range(bars):
        out.append((5 * j, d.o[t, j], d.h[t, j], d.l[t, j], d.c[t, j]))
        out.append((5 * j + 4, d.c[t, j], d.c[t, j], d.c[t, j], d.c[t, j]))
    return out


def test_the_update_says_what_the_study_scored_at_that_time(data):
    d, vix = data
    t = 700
    f = us.forecasts(d, vix)
    for bars in (1, 30, 69):
        r = morning.during(d, vix, d.dates[t], minutes_of(d, t, bars), d.dates[t])
        assert r["as_at"] == us.clock(bars) and r["price"] == d.c[t, bars - 1]
        assert r["reading"] == pytest.approx(np.sqrt(f["updated"][bars - 1, t] / f["kept"][bars - 1, t]), rel=1e-9)


def test_the_update_reads_nothing_after_now(data):
    d, vix = data
    t = 700
    wild = ds.Days(d.dates, d.o.copy(), d.h.copy(), d.l.copy(), d.c.copy(), d.bars)
    for k in (wild.o, wild.h, wild.l, wild.c):
        k[t:] *= 1.5
    ask_ = lambda days_: morning.during(days_, vix, d.dates[t], minutes_of(d, t, 30), d.dates[t])
    assert ask_(wild) == ask_(d)
    # A minute of a bar that has not finished changes nothing either.
    unfinished = minutes_of(d, t, 30) + [(151, d.c[t, 29] * 1.05, d.c[t, 29] * 1.05, d.c[t, 29], d.c[t, 29] * 1.05)]
    assert morning.during(d, vix, d.dates[t], unfinished, d.dates[t]) == ask_(d)


def test_the_update_refuses_bars_it_cannot_trust(data):
    d, vix = data
    t = 700
    bars = minutes_of(d, t, 30)
    with pytest.raises(ValueError, match="do not start at 09:15"):
        morning.today_slots(bars[2:])
    with pytest.raises(ValueError, match="first update comes at 09:20"):
        morning.today_slots(bars[:1])
    with pytest.raises(ValueError, match="gaps"):
        morning.today_slots(bars[:10] + bars[40:])
    assert len(morning.today_slots(minutes_of(d, t, 75))[1]) == 69       # nothing is updated after 15:00


def test_the_update_fits_and_counts_nothing_held_back(data):
    d, vix = data
    t, lock = 780, d.dates[650]
    ask_ = lambda days_: morning.during(days_, vix, d.dates[t], minutes_of(d, t, 30), lock)
    wild = ds.Days(d.dates, d.o, d.h.copy(), d.l.copy(), d.c, d.bars)
    wild.h[650:t] *= 1.1
    wild.l[650:t] *= 0.9
    a = ask_(d)
    assert ask_(wild) == a and a["fitted_to"] == d.dates[649].isoformat()
