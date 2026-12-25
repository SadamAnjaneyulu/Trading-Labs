from dataclasses import replace
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pytest

from engine import next15_markets as m
from engine.lake import Lake

NQ = m.MARKETS["NQ"]


def grid(n=400, seed=2, carry=0.0, slots=78) -> m.Grid:
    """Random walk days with wandering size. `carry` is the share of each bar's move repeated in the next."""
    rng = np.random.default_rng(seed)
    dates, d = [], date(2022, 1, 3)
    while len(dates) < n:
        if d.weekday() < 5:
            dates.append(d)
        d += timedelta(days=1)
    level = 0.001 * np.exp(np.clip(np.cumsum(rng.normal(0, 0.12, n)), -1, 1))
    moves = rng.normal(0, 1, (n, slots)) * level[:, None]
    for j in range(1, slots):
        moves[:, j] += carry * moves[:, j - 1]
    close = 12000 * np.exp(np.cumsum(moves.ravel())).reshape(n, slots)
    open_ = np.r_[12000, close.ravel()[:-1]].reshape(n, slots)
    high = np.maximum(open_, close) * (1 + np.abs(rng.normal(0, level[:, None] / 2, (n, slots))))
    low = np.minimum(open_, close) * (1 - np.abs(rng.normal(0, level[:, None] / 2, (n, slots))))
    volume = rng.lognormal(6, 0.7, (n, slots))
    last = np.r_[np.nan, close[:-1, -1]]
    top, bottom = np.r_[np.nan, high.max(axis=1)[:-1]], np.r_[np.nan, low.min(axis=1)[:-1]]
    return m.Grid(dates, open_, high, low, close, volume, np.full(n, slots), last, top, bottom,
                  open_[:, 0] * 1.004, open_[:, 0] * 0.996)


def changed(g: m.Grid, day: int, bar: int) -> m.Grid:
    """The same days with everything from that bar of that day onwards replaced."""
    wild = np.exp(np.random.default_rng(9).normal(0, 0.03, g.o.shape))
    wild[:day] = 1
    wild[day, :bar] = 1
    later = np.r_[np.ones(day + 1), np.full(g.n - day - 1, 1.02)]
    open_ = g.o * wild
    open_[day, 0] = g.o[day, 0]
    return m.Grid(g.dates, open_, g.h * wild, g.l * wild, g.c * wild, g.v * wild ** 20, g.bars, g.prev_close * later,
                  g.prev_high * later, g.prev_low * later, g.night_high * later, g.night_low * later)


def test_nothing_known_at_a_time_uses_what_had_not_printed():
    g, partner = grid(), grid(seed=3)
    day, bar = 320, 30
    a, b = m.table(NQ, g, partner), m.table(NQ, changed(g, day, bar), changed(partner, day, bar))
    ks = list(m.times(NQ))
    upto = ks.index(bar) + 1
    for name in ("X", "Z", "usual", "recent", "today"):
        np.testing.assert_allclose(a[name][:day], b[name][:day], rtol=1e-9, err_msg=name)
        np.testing.assert_allclose(a[name][day, :upto], b[name][day, :upto], rtol=1e-9, err_msg=name)
    for q in a["base"]:
        np.testing.assert_allclose(a["base"][q][:day + 1, :upto], b["base"][q][:day + 1, :upto], rtol=1e-9)
    assert not np.allclose(a["X"][day, upto:], b["X"][day, upto:])
    one, two = m.events(NQ, g, partner), m.events(NQ, changed(g, day, bar), changed(partner, day, bar))
    assert set(one) == {(e, s) for e in m.EVENTS for s in ("up", "down")}
    for key in one:
        np.testing.assert_array_equal(one[key][:day], two[key][:day], err_msg=str(key))
        np.testing.assert_array_equal(one[key][day, :upto], two[key][day, :upto], err_msg=str(key))


def test_the_outcome_is_the_next_three_bars():
    g = grid(80)
    t = m.table(NQ, g)
    i, k = 5, list(m.times(NQ))[5]                                  # day 70, asked after k bars
    now, later = g.c[70, k - 1], g.c[70, k + 2]
    assert t["y"]["up"][70, i] == float(later > now)
    assert t["ahead"][70, i] == pytest.approx(later - now)
    late = m.table(NQ, g, delay=1)
    assert late["ahead"][70, i] == pytest.approx(g.c[70, k + 3] - g.c[70, k])
    assert np.isnan(late["y"]["up"][70, -1])                        # would run past the close


def test_the_number_of_tries_matches_the_rules():
    signed = sum(len(m.events(replace(s), grid(70, slots=s.slots), grid(70, seed=3, slots=s.slots) if s.partner else None))
                 for s in m.MARKETS.values())
    assert signed * 2 == m.EVENT_TRIES
    assert len(m.MARKETS) * len(m.QUESTIONS) * 2 == m.MODEL_TRIES


def _bars(day: date, zone: str, start: int, minutes: int, price: float):
    """1 minute bars from `start` seconds after local midnight of `day`."""
    midnight = datetime(day.year, day.month, day.day, tzinfo=ZoneInfo(zone))
    first = int(midnight.timestamp()) + start
    sec = np.arange(first, first + 60 * minutes, 60)
    p = price + np.arange(minutes) * 0.01
    return [day] * minutes, sec, p, p + 1, p - 1, p, np.ones(minutes)


def test_bars_are_built_by_the_clock_and_old_prices_are_shifted_to_today():
    one, two = date(2023, 3, 10), date(2023, 3, 13)                 # US clocks change in between
    parts = [_bars(one, "America/New_York", NQ.opens, 390, 100.0),
             _bars(two, "America/New_York", -6 * 3600, 60, 200.0),  # the evening before, 18:00 on
             _bars(two, "America/New_York", NQ.opens, 390, 150.0)]
    dates = [d for p in parts for d in p[0]]
    columns = [np.concatenate([p[i] for p in parts]) for i in range(1, 7)]
    shift = np.r_[np.full(390, 10.0), np.zeros(450)]                # a roll: day one sits 10 points lower as traded
    g = m.build(NQ, dates, *columns, shift)
    assert g.dates == [one, two] and list(g.bars) == [78, 78]
    assert g.o[0, 0] == 100.0 and g.c[1, 0] == pytest.approx(150.04) and g.v[1, 0] == 5
    assert np.isnan(g.prev_close[0]) and g.prev_close[1] == pytest.approx(100.0 + 3.89 + 10)
    assert g.night_low[1] == pytest.approx(199.0) and g.night_high[1] == pytest.approx(201.59)


def test_a_thin_day_and_a_day_without_its_open_are_left_out():
    dates, parts = [date(2023, 1, 3), date(2023, 1, 4), date(2023, 1, 5)], []
    parts.append(_bars(dates[0], "America/New_York", NQ.opens, 390, 100.0))
    parts.append(_bars(dates[1], "America/New_York", NQ.opens + 600, 380, 100.0))     # first slot missing
    parts.append(_bars(dates[2], "America/New_York", NQ.opens, 180, 100.0))           # early close
    g = m.build(NQ, [d for p in parts for d in p[0]], *[np.concatenate([p[i] for p in parts]) for i in range(1, 7)])
    assert g.dates == [dates[0]]


def test_the_unseen_days_are_never_loaded(tmp_path):
    import pyarrow as pa

    from engine.lake import BARS_SCHEMA

    lake = Lake(str(tmp_path))
    for day in (date(2025, 6, 30), date(2025, 7, 1)):
        _, sec, o, h, l, c, v = _bars(day, "America/New_York", NQ.opens, 390, 100.0)
        n = len(sec)
        t = pa.table([pa.array(sec * 1_000_000, pa.timestamp("us", tz="UTC")), pa.array([day] * n, pa.date32()),
                      pa.array(o), pa.array(h), pa.array(l), pa.array(c), pa.array(v), pa.nulls(n, pa.float64())],
                     schema=BARS_SCHEMA)
        for symbol in ("NQ", "NQ_RAW"):
            lake.write_bars(t, "cme", symbol, "1m")
    assert m.load(lake, NQ).dates == [date(2025, 6, 30)]


def _calls(carry: float, q: str, seed: int) -> dict:
    t = m.table(NQ, grid(700, seed=seed, carry=carry))
    y = t["y"][q]
    line = (m.nx.walk(t["X"], y) - y) ** 2
    return {"over_base": m.compare((t["base"][q] - y) ** 2, line),
            "over_clock": m.compare((m.nx.walk(t["X"][:, :, m.CLOCK_X], y) - y) ** 2, line)}


def test_noise_passes_nothing_and_a_carried_move_is_found():
    bar = m.LUCK / m.MODEL_TRIES
    for seed in (2, 5):
        for q in ("up", "directional"):
            assert not all(m.beats(r, bar) for r in _calls(0.0, q, seed).values()), (seed, q)
    assert all(m.beats(r, bar) for r in _calls(0.4, "up", 2).values())


def test_counting_one_time_of_day_at_a_time_is_too_weak_a_rival():
    """Pure noise, yet the fitted line "beats" the share at that time of day. This is why the clock rival exists."""
    r = _calls(0.0, "directional", 2)
    assert r["over_base"]["gain"] > 0 > r["over_clock"]["gain"]


def test_an_event_needs_thirty_days_and_is_counted_once_a_day():
    present = np.array([[False, True, True], [False, False, False]])
    assert m.first_of_day(present).tolist() == [[False, True, False], [False, False, False]]
    assert m.outcome(np.ones(29)) == {"days": 29}
    r = m.outcome(np.random.default_rng(1).normal(0.3, 1, 400))
    assert r["luck"] < 0.001 and r["first_half"] > 0 and r["second_half"] > 0


def _score(gain=0.01, luck=1e-6):
    return {"gain": gain, "luck": luck, "first_half": gain, "second_half": gain}


def _against(score):
    return {r: score for r in ("over_base", "over_clock", "over_recent", "over_day")}


def _result(line=_score(), trees=_score(), over_line=_score(-0.01), late=_score()):
    models = {q: {"line": _against(line), "trees": _against(trees) | {"over_line": over_line}} for q in m.QUESTIONS}
    return {"models": models, "late": {"up": {"line": _against(late), "trees": _against(late)}}, "events": {}}


def test_a_model_pass_needs_the_pair_the_late_start_and_trees_must_beat_the_line():
    both = {n: _result() for n in ("NQ", "ES")}
    assert m.model_verdicts(both)["NQ"] == {"up": "line", "directional": "line", "size": "line"}
    assert m.model_verdicts({"NQ": _result()})["NQ"]["up"] is None
    assert m.model_verdicts(both | {"ES": _result(line=_score(-0.01), trees=_score(-0.01))})["NQ"]["size"] is None
    assert m.model_verdicts(both | {"NQ": _result(late=_score(0.01, 0.4))})["NQ"]["up"] is None
    assert m.model_verdicts(both | {"NQ": _result(over_line=_score())})["NQ"]["size"] == "trees"
    india = {n: _result() for n in ("NIFTY", "BANKNIFTY")}
    assert m.model_verdicts(india)["NIFTY"]["size"] is None      # their line was tested before
    assert m.model_verdicts(india | {"NIFTY": _result(over_line=_score())})["NIFTY"]["size"] == "trees"


def test_an_event_pass_needs_the_same_sign_on_the_pair():
    good = {"gain": -0.1, "luck": 1e-5, "first_half": -0.1, "second_half": -0.1}
    row = {"sharp_move:up": {"up": good, "size": {"days": 5}}}
    results = {"NQ": {"events": row}, "ES": {"events": row}}
    assert m.event_verdicts(results) == ["NQ sharp_move:up up", "ES sharp_move:up up"]
    assert m.event_verdicts({"NQ": {"events": row}}) == []
    assert m.event_verdicts({"BTC": {"events": row}}) == ["BTC sharp_move:up up"]


def test_one_market_runs_end_to_end():
    pytest.importorskip("lightgbm")
    spec = m.MARKETS["NQ"]
    r = m.study(spec, grid(320), grid(320, seed=3), None)
    assert r["models"]["up"]["trees"]["over_line"]["days"] > 20
    assert r["models"]["size"]["line"]["over_recent"]["days"] >= 100
    assert r["events"]["sharp_move:up"]["up"]["days"] >= m.FEWEST
    import json

    json.dumps(m._clean(r), allow_nan=False)


def test_the_unseen_check_is_what_passed_and_judges_only_those_days():
    assert len(m.EXAM_MODELS) + len(m.EXAM_EVENTS) == 15
    g = grid(200)
    t = m.table(NQ, g)
    keep = np.arange(g.n) >= 150
    rows = m.event_study(NQ, g, t, keep=keep)
    every = m.event_study(NQ, g, t)
    assert 0 < rows["sharp_move:up"]["up"]["days"] <= 50 < every["sharp_move:up"]["up"]["days"]
    loss = m.judged((t["base"]["up"] - t["y"]["up"]) ** 2, keep)
    assert m.compare(loss, loss)["days"] == 50


def test_an_unseen_pass_needs_the_sign_found_before_the_pair_and_the_late_start():
    size = {r: _score() for r in m.RIVALS["size"]}
    call = {r: _score() for r in m.RIVALS["up"]}
    models = {"NQ": {"size": {"line": size}}, "ES": {"size": {"line": size}},
              "BTC": {"up": {"trees": call}, "directional": {"trees": call}}}
    events = {}
    for name, key, label, sign in m.EXAM_EVENTS:
        events.setdefault(name, {}).setdefault(key, {})[label] = _score(0.1 * sign)
    events["ES"] = {"first_30_break:up": {"size": _score(-0.1)}}
    late = {"BTC": {"up": {"trees": call}}}
    assert all(m.exam_verdicts(models, late, events).values())
    events["BTC"]["sharp_move:down"]["up"] = _score(-0.1)            # the other way round from what was found
    events["ES"] = {"first_30_break:up": {"size": _score(0.1)}}
    models["ES"]["size"]["line"] = size | {"over_day": _score(-0.01)}
    r = m.exam_verdicts(models, {}, events)
    failed = {k for k, v in r.items() if not v}
    assert failed == {"NQ size", "ES size", "BTC up", "BTC sharp_move:down up", "NQ first_30_break:up size"}


def test_percent_right_is_a_coin_on_noise_and_not_on_a_carried_move():
    pytest.importorskip("lightgbm")
    from engine import next15_accuracy as acc

    out = {}
    for carry in (0.0, 0.3):
        g = grid(360, carry=carry)
        early = np.arange(g.n) < 300
        out[carry] = acc.measure(NQ, g, None, None, {"earlier": early, "later": ~early})
    flat, trend = out[0.0]["earlier"], out[0.3]["earlier"]
    assert abs(flat["up"]["line"]["right"] - 0.5) < 0.02 and trend["up"]["line"]["right"] > 0.54
    size = flat["size"]["line"]
    assert 0.5 < size["within_one"] < 0.85 and size["within_one"] < size["within_two"] <= 1
    naive = flat["size"]["naive"]
    assert naive["quiet_within_one"] - naive["busy_within_one"] > size["quiet_within_one"] - size["busy_within_one"]
    assert out[0.0]["later"]["size"]["line"]["calls"] == 60 * len(list(m.times(NQ)))
