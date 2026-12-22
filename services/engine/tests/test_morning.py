from datetime import timedelta

import numpy as np
import pytest

from engine import day_study as ds
from engine import morning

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
