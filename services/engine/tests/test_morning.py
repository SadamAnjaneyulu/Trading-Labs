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


def test_recent_sessions_join_the_stored_ones_only_without_a_gap():
    from datetime import date, datetime, timezone

    from engine.recent import RecentBar, added, topped

    def bar(day, hour, minute, price=100.0):
        at = datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc).timestamp() - 19_800       # IST
        return RecentBar(at=int(at * 1000), open=price, high=price + 1, low=price - 1, close=price)

    stored = added.__globals__["pa"].table({
        "ts": [datetime(2026, 12, 21, 3, 45, tzinfo=timezone.utc)], "session_date": [date(2026, 12, 21)],
        "open": [90.0], "high": [91.0], "low": [89.0], "close": [90.0], "volume": [0.0], "open_interest": [None],
    }, schema=added.__globals__["BARS_SCHEMA"])
    recent = [bar(21, 9, 15), bar(21, 9, 16), bar(22, 9, 15, 110), bar(22, 15, 45), bar(23, 9, 15, 120)]

    out = topped(stored, recent, date(2026, 12, 23))
    # The half downloaded 21st is replaced, the 22nd is added, after hours is dropped and the 23rd is not read yet.
    assert out["session_date"].to_pylist() == [date(2026, 12, 21)] * 2 + [date(2026, 12, 22)]
    assert out["close"].to_pylist() == [100.0, 100.0, 110.0]
    # Without the stored day among them there could be a missing session in between, so nothing is added.
    assert added(stored, [bar(23, 9, 15)], date(2026, 12, 24)).num_rows == 0
    assert topped(stored, None, date(2026, 12, 24)) is stored


def test_the_card_reads_recent_days_the_store_lacks(monkeypatch):
    from datetime import datetime, timezone

    import pyarrow as pa

    from engine.lake import BARS_SCHEMA
    from engine.recent import RecentBar

    d = days(800)
    price = {i: float(d.c[i, -1]) for i in range(d.n)}

    def minutes(i):
        opening = datetime.combine(d.dates[i], datetime.min.time(), timezone.utc).timestamp() + ds.OPEN_UTC
        return [RecentBar(at=int((opening + 60 * m) * 1000), open=price[i], high=price[i] + 1, low=price[i] - 1,
                          close=price[i]) for m in range(375)]

    def table(bars, i):
        return pa.table({
            "ts": [datetime.fromtimestamp(b.at / 1000, timezone.utc) for b in bars], "session_date": [d.dates[i]] * len(bars),
            **{k: [getattr(b, k) for b in bars] for k in ("open", "high", "low", "close", "volume")},
            "open_interest": [None] * len(bars)}, schema=BARS_SCHEMA)

    held = ds.Days(d.dates[:798], d.o[:798], d.h[:798], d.l[:798], d.c[:798], d.bars[:798])
    vix = {x: 15.0 for x in held.dates}
    stored_bars = table(minutes(797), 797)
    monkeypatch.setattr(morning, "_stored", lambda today: (held, vix))
    monkeypatch.setitem(morning._BARS, d.dates[799], stored_bars)

    recent = morning.Recent(nifty=minutes(797) + minutes(798), vix=minutes(798))
    days_, vix_, bars = morning._read(d.dates[799], recent)
    assert days_.dates == d.dates[:799] and days_.c.shape == (799, ds.BARS_A_DAY)
    assert vix_[d.dates[798]] == price[798] and bars.num_rows == 750
    assert morning._read(d.dates[799], None)[0] is held
