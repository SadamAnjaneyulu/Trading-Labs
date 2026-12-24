"""The retest of the site's forecasts on newer days, on made up prices."""
import math
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import day_study as ds
from engine import morning
from engine import next15 as live
from engine import next15_study as nx
from engine import update_study as us
from engine.forecasting import calibration as cal
from engine.forecasting import check as fc
from engine.forecasting import evaluation as ev

from test_day_study import days
from test_desk15_study import vix_for

N, LOCK, FIRST = 780, 650, 680


def bars_of(d: ds.Days) -> pa.Table:
    """Five one minute bars a slot that make up those 5 minute bars."""
    rows = {k: [] for k in ("ts", "open", "high", "low", "close", "volume", "session_date")}
    for i, day in enumerate(d.dates):
        opening = datetime.combine(day, datetime.min.time(), timezone.utc) + timedelta(seconds=ds.OPEN_UTC)
        for j in range(75):
            o, h, l, c = d.o[i, j], d.h[i, j], d.l[i, j], d.c[i, j]
            for m, (a, b, x, y) in enumerate([(o, o, o, o), (o, h, o, h), (h, h, l, l), (l, c, l, c), (c, c, c, c)]):
                rows["ts"].append(opening + timedelta(minutes=5 * j + m))
                for k, v in zip(("open", "high", "low", "close", "volume", "session_date"), (a, b, x, y, 0.0, day)):
                    rows[k].append(v)
    return pa.table({k: pa.array(v, pa.timestamp("us", tz="UTC") if k == "ts" else None) for k, v in rows.items()})


@pytest.fixture(scope="module")
def made():
    d = days(N)
    return d, vix_for(d), fc.Data(bars_of(d), vix_for(d), frozen_before=d.dates[LOCK], first=d.dates[FIRST])


@pytest.fixture(scope="module")
def got(made):
    return fc.gather(made[2])


def test_the_bars_build_back_into_the_same_days(made):
    d, _, data = made
    assert data.days.dates == d.dates
    assert np.allclose(data.days.h, d.h) and np.allclose(data.days.c, d.c)
    assert data.scored.sum() == N - FIRST and data.frozen.sum() == LOCK


def test_the_card_columns_are_what_the_site_would_have_said(made, got):
    d, vix, data = made
    row, t = 17, FIRST + 17
    out = morning.card(data.days, vix, d.dates[t], float(d.o[t, 0]), d.dates[LOCK], data.minutes)
    assert got["morning"]["said"][row, 0] == out["levels"][0]["reached"] / out["levels"][0]["of"]
    assert got["morning"]["hit"][row, 0] == (d.h[t].max() >= out["levels"][0]["price"])
    assert fc.SIZES[got["morning"]["label"][row]] == out["size"]["label"]
    # The card's standard deviation is one frozen number times the square root of the variance used for scoring.
    other = morning.card(data.days, vix, d.dates[t + 9], float(d.o[t + 9, 0]), d.dates[LOCK])
    var = got["base"]["model"]
    assert math.log1p(out["sd"]) / math.sqrt(var[t]) == pytest.approx(math.log1p(other["sd"]) / math.sqrt(var[t + 9]))


def test_the_update_scored_here_is_the_one_the_site_shows(made, got):
    d, vix, data = made
    t = FIRST + 23
    for bars in (fc.SHOWN[0], fc.SHOWN[-1]):
        minutes = [x for x in data.day_minutes(d.dates[t]) if x[0] < 5 * bars]
        out = morning.during(data.days, vix, d.dates[t], minutes, d.dates[LOCK])
        i = us.TIMES.index(bars)
        mine = math.sqrt(got["during"]["updated"][i, t] / got["during"]["site_kept"][i, t])
        assert out["reading"] == pytest.approx(mine, rel=1e-9)


def test_the_quarter_hour_columns_are_the_panel_reading(made, got):
    d, vix, data = made
    t, bars = FIRST + 31, 30
    minutes = [x for x in data.day_minutes(d.dates[t]) if x[0] < 5 * bars]
    first = ds.Days(d.dates[:t], data.days.o[:t], data.days.h[:t], data.days.l[:t], data.days.c[:t], data.days.bars[:t])
    out = live.reading(first, vix, d.dates[t], minutes, d.dates[LOCK])
    i, q = nx.TIMES.index(bars), got["quarter"]
    assert out["up"]["chance"] == pytest.approx(q["chance"][t, i], rel=1e-9)
    assert math.log1p(out["sd"]) == pytest.approx(q["sd"][t, i], rel=1e-9)
    assert out["ranges"][0]["inside"] / out["ranges"][0]["of"] == pytest.approx(q["inside_said"][i, 0], rel=1e-9)


def test_newer_days_change_nothing_that_was_fitted(made, got):
    d, vix, _ = made
    rng = np.random.default_rng(11)
    move = np.ones(d.n)
    move[FIRST:] = rng.uniform(0.9, 1.1, d.n - FIRST)            # every scored day at another price level
    stretch = lambda x: np.where((np.arange(d.n) >= FIRST)[:, None], x[:, :1] + 3 * (x - x[:, :1]), x) * move[:, None]
    other = ds.Days(d.dates, stretch(d.o), stretch(d.h), stretch(d.l), stretch(d.c), d.bars)
    data = fc.Data(bars_of(other), vix, frozen_before=d.dates[LOCK], first=d.dates[FIRST])
    base = fc.base_fit(data)
    q = fc.quarter_hour(data, base)
    assert q["ab"] == pytest.approx(got["quarter"]["ab"], rel=1e-9)
    assert np.allclose(q["inside_said"], got["quarter"]["inside_said"])
    cards = fc.morning_cards(data, list(range(FIRST, FIRST + 3)))
    assert np.allclose(cards["said"][0], got["morning"]["said"][0])


def test_the_whole_check_runs_and_marks_each_forecast(made):
    out = fc.check(made[2])
    assert out["scored_days"] == N - FIRST and out["first_day"] == made[0].dates[FIRST].isoformat()
    verdict = out["verdict"]
    assert set(verdict) == {"9:15 levels", "9:15 size of day", "calm, normal, wild", "during the day",
                            "15 min size", "15 min up chance", "15 min up, rescaled", "touch odds"}
    assert set(verdict["9:15 levels"]["each"]) == set(fc.LEVEL_NAMES)
    assert verdict["9:15 size of day"]["against"]["India VIX"]["days"] == N - FIRST
    assert all(x["passes"] in (True, False) for x in verdict["touch odds"].values())
    assert out["calibration"]["15 min up"]["count"] > 1000


def test_coverage_counts_without_scoring(made):
    c = fc.coverage(made[2])
    assert c["sessions"] == N - FIRST == c["with_70_of_75_bars"] == c["with_350_minutes"] and c["without_vix"] == 0


def test_a_level_must_be_within_five_points_and_a_rare_one_not_doubled():
    said = np.full(100, 0.30)
    hit = np.r_[np.ones(34), np.zeros(66)]
    assert ev.level(said, hit)["passes"] is True
    assert ev.level(said, np.r_[np.ones(36), np.zeros(64)])["passes"] is False
    rare = np.full(100, 0.02)
    five = np.r_[np.ones(5), np.zeros(95)]
    assert ev.level(rare, five)["passes"] is True and ev.level(rare, five, "event")["passes"] is False
    assert ev.level(1 - rare, 1 - five, "miss")["passes"] is False
    assert ev.level(said[:10], hit[:10])["passes"] is None


def test_beats_needs_the_rival_to_be_worse_beyond_luck():
    rng = np.random.default_rng(1)
    assert ev.beats(rng.normal(0.5, 1, 300), 0.05, halves=True)["passes"] is True
    assert ev.beats(rng.normal(-0.5, 1, 300), 0.05)["passes"] is False
    late = np.r_[np.full(150, -0.1), rng.normal(1, 0.1, 150)]
    assert ev.beats(late, 0.05, halves=True)["passes"] is False
    assert ev.beats(np.ones(10), 0.05)["passes"] is None
    assert ev.holm([0.04, 0.01]) == [0.04, 0.02]


def test_calibration_by_hand_and_the_rescaling_finds_the_right_numbers():
    p, y = np.array([0.25, 0.25, 0.75, 0.75]), np.array([0, 1, 1, 1])
    r = cal.report(p, y)
    assert r["brier"] == pytest.approx((0.0625 + 0.5625 + 0.0625 + 0.0625) / 4)
    assert r["expected_calibration_error"] == pytest.approx(0.5 * 0.25 + 0.5 * 0.25)
    assert r["log_loss"] == pytest.approx(-(math.log(0.75) + math.log(0.25) + 2 * math.log(0.75)) / 4)
    rng = np.random.default_rng(4)
    said = rng.uniform(0.2, 0.8, 200_000)
    true = cal.rescale(said, (0.2, 0.5))
    a, b = cal.fit_rescale(said, (rng.random(len(said)) < true).astype(float))
    assert a == pytest.approx(0.2, abs=0.02) and b == pytest.approx(0.5, abs=0.04)
