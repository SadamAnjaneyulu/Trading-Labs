from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import analogs, day_study as ds

NEVER = (date(1900, 1, 1), date(1900, 1, 1))


def make(rows, start=date(2024, 1, 1)):
    """One day per row: (opening gap in points, price after the first 15 minutes less the open, close less that price).
    Every session before closes at 10000. The path is flat between the marks named."""
    n = len(rows)
    o, c = np.empty((n, 75)), np.empty((n, 75))
    prev = {}
    dates = [start + timedelta(days=i) for i in range(n)]
    for i, (gap, early, rest) in enumerate(rows):
        opened = 10000 + gap
        o[i], c[i] = opened, opened + early
        o[i, 0] = opened
        c[i, 74] = opened + early + rest
        prev[dates[i]] = 10000.0
    h, l = np.maximum(o, c), np.minimum(o, c)
    return ds.Days(dates, o, h, l, c, np.full(n, 75)), prev


FLAT = [(0, 0, 0)] * analogs.USUAL_DAYS      # history for the usual day's size; never a match for a 65 point gap


def table(rows, held=NEVER):
    d, prev = make(FLAT + rows)
    return analogs.Table(d, prev, *held)


def test_counts_what_followed_the_days_that_matched():
    # Three days like today (gap near +65), two of which closed higher; one with a different gap.
    t = table([(60, 0, 30), (70, 0, 10), (66, 0, -20), (200, 0, -50)])
    r = analogs.study(t, 0, "points", "since_open", 65, 0, 10000)
    assert r["used"] == {"gap": [60, 70], "move": None}             # 0.05% of 10000 is 5 points, both edges kept
    close = r["horizons"][-1]
    assert (r["n"], close["up"], close["down"]) == (3, 2, 1)
    assert close["median"] == pytest.approx(10 / 10070 * 100)
    assert close["base_n"] == 4 and close["base_up"] == pytest.approx(2 / 4)    # the 20 warm up days are not counted
    assert close["verdict"] == "too_few"
    assert [x["date"] for x in r["recent"]] == ["2024-01-23", "2024-01-22", "2024-01-21"]


def test_a_later_check_also_matches_the_move_since_the_open_and_measures_from_then():
    t = table([(65, -20, 40), (65, -22, -40), (65, +30, 40)])
    r = analogs.study(t, 1, "points", "since_open", 65, -20, 10000)
    assert r["n"] == 2 and r["time"] == "09:30"
    close = r["horizons"][-1]
    assert (close["up"], close["down"]) == (1, 1)
    assert r["price"] == 10045
    # the other ways of matching use their own number
    assert analogs.study(t, 1, "points", "from_prev", 65, 45, 10000)["n"] == 2
    last = analogs.study(t, 1, "points", "last15", 65, -20, 10000)
    assert last["used"]["gap"] is None and last["n"] == 2


def test_percent_compares_like_with_like_and_a_given_range_replaces_the_default():
    t = table([(65, 0, 10), (100, 0, 10)])
    assert analogs.study(t, 0, "pct", "since_open", 65, 0, 10000)["n"] == 1
    wide = analogs.study(t, 0, "pct", "since_open", 65, 0, 10000, gap_band=(0.5, 1.1))
    assert wide["n"] == 2 and wide["used"]["gap"] == [0.5, 1.1]
    # at twice the index level the same percent is twice the points, so no past day is that large a gap
    assert analogs.study(t, 0, "pct", "since_open", 130, 0, 20000)["n"] == 1


def test_the_usual_day_unit_divides_by_the_days_before_only():
    d, prev = make([(0, 0, 100)] * analogs.USUAL_DAYS + [(65, 0, 10), (65, 0, 10)])
    t = analogs.Table(d, prev, *NEVER)
    assert t.usual == pytest.approx([100 / 10100 * 100, 100 / 10100 * 100], rel=1e-3)
    assert analogs.study(t, 0, "usual", "since_open", 65, 0, 10000)["n"] >= 1


def test_held_back_days_are_neither_matched_nor_counted():
    rows = [(65, 0, 10), (65, 0, -10), (65, 0, -10)]
    held = (date(2024, 1, 22), date(2024, 1, 23))
    t = table(rows, held)
    r = analogs.study(t, 0, "points", "since_open", 65, 0, 10000)
    assert r["n"] == 1 and r["horizons"][-1]["base_n"] == 1
    assert [x["date"] for x in r["recent"]] == ["2024-01-21"]


def test_the_previous_close_needs_a_whole_recent_session():
    def bar(day, hh, mm, close):
        ts = datetime(day.year, day.month, day.day, hh, mm, tzinfo=timezone.utc) - timedelta(hours=5, minutes=30)
        return ts, day, close

    days = [date(2024, 1, 1), date(2024, 1, 2), date(2024, 1, 3), date(2024, 1, 15)]
    rows = [bar(days[0], 15, 29, 100.0), bar(days[1], 11, 0, 101.0), bar(days[2], 15, 29, 102.0), bar(days[3], 15, 29, 103.0)]
    ts, sd, close = zip(*rows)
    t = pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(sd, pa.date32()), "close": close})
    # 2 Jan follows a whole session. 3 Jan follows one that stops at 11:00. 15 Jan follows a 12 day break.
    assert analogs.previous_closes(t) == {days[1]: 100.0}


def test_no_match_says_so_and_a_bad_request_is_refused():
    t = table([(65, 0, 10)])
    r = analogs.study(t, 0, "points", "since_open", 900, 0, 10000)
    assert r["n"] == 0 and r["horizons"][-1]["median"] is None and r["horizons"][-1]["interval"] is None
    assert r["path"]["median"] == [] and r["reach"]["up"] is None
    with pytest.raises(ValueError):
        analogs.study(t, 25, "points", "since_open", 65, 0, 10000)


def test_the_hour_is_left_out_near_the_close_and_short_days_still_count():
    d, prev = make(FLAT + [(65, 0, 10)])
    d.bars[-1] = 70
    for k in (d.o, d.h, d.l, d.c):
        k[-1, 70:] = np.nan
    t = analogs.Table(d, prev, *NEVER)
    r = analogs.study(t, 24, "points", "since_open", 65, 0, 10000)
    assert [h["key"] for h in r["horizons"]] == ["next15", "close"]
    assert r["n"] == 1 and r["reach"]["up"] == 0


def test_percent_and_points_are_answered_side_by_side():
    t = table([(65, 0, 10), (100, 0, -10), (130, 0, 10)])
    # at twice the level: 130 points is the same percent as 65 was
    r = analogs.answer(t, 0, "pct", "since_open", 130, 0, 20000)
    pct, points = r["both"]
    assert (pct["unit"], pct["n"], points["unit"], points["n"]) == ("pct", 1, "points", 1)
    assert pct["horizons"][-1]["up"] == 1 and r["n"] == pct["n"]
    assert points["used"]["gap"] == [120, 140]
    # a range typed over changes only the unit it was typed in
    wide = analogs.answer(t, 0, "points", "since_open", 65, 0, 10000, gap_band=(0, 200))
    assert [x["n"] for x in wide["both"]] == [1, 3] and wide["n"] == 3
