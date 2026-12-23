"""The key level test on made-up data: which strike is a level, what counts as a turn, and that the comparison
tells levels that turn price from ordinary ones."""
import io
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq

from engine import levels_study as lv


def test_levels_are_the_biggest_call_above_and_put_below():
    strike = np.array([90.0, 100.0, 110.0, 120.0, 130.0, 90.0, 80.0])
    call = np.array([True, True, True, True, True, False, False])
    oi = np.array([999.0, 50.0, 70.0, 70.0, 10.0, 5.0, 40.0])
    assert lv.pick_levels(strike, call, oi, 100.0) == {"call": 110.0, "put": 80.0}
    assert lv.pick_levels(strike[:5], call[:5], oi[:5], 100.0) == {"call": 110.0}


def test_closing_open_interest_is_the_last_value_seen():
    strike, call, oi = lv.closing_oi(np.array([3, 1, 2, 1]), np.array([100.0, 100.0, 100.0, 100.0]),
                                     np.array([True, True, True, False]), np.array([0.0, 5.0, 8.0, 2.0]))
    assert sorted(zip(strike.tolist(), call.tolist(), oi.tolist())) == [(100.0, False, 2.0), (100.0, True, 8.0)]


def seen(bars, level=100.0, sign=1, move=10):
    high, low = np.array([b[0] for b in bars], float), np.array([b[1] for b in bars], float)
    return lv.outcome(high, low, np.arange(len(bars)) + lv.ENTRY, level, sign, move)


def test_turn_break_both_neither_and_untouched():
    assert seen([(95, 90), (101, 96), (99, 89)]) == "turn"
    assert seen([(101, 96), (111, 100)]) == "break"
    assert seen([(101, 96), (111, 89)]) == "break"            # one bar doing both is no turn
    assert seen([(101, 80), (105, 95)]) == "neither"          # the touching bar's low may have come first
    assert seen([(112, 80)]) == "break"
    assert seen([(99, 90)]) is None
    assert seen([(104, 99), (111, 101)], sign=-1) == "turn"   # support: up 10 from the level
    assert seen([(104, 99), (101, 89)], sign=-1) == "break"


def test_a_touch_after_three_is_not_counted():
    high, low = np.array([101.0]), np.array([99.0])
    assert lv.outcome(high, low, np.array([lv.LAST_TOUCH]), 100.0, 1, 10) is None
    assert lv.outcome(high, low, np.array([lv.LAST_TOUCH - 1]), 100.0, 1, 10) == "neither"


def test_comparison_strikes_are_on_the_same_side_never_the_level():
    assert lv.nearest_other(24210.0, 24180.0, 1, 24200.0, None) == 24250.0
    assert lv.nearest_other(24210.0, 24180.0, 1, 24300.0, None) == 24200.0
    assert lv.nearest_other(24150.0, 24180.0, 1, 24500.0, None) == 24200.0
    assert lv.nearest_other(24210.0, 24180.0, 1, 24200.0, 500) == 24500.0
    assert lv.nearest_other(23960.0, 24180.0, -1, 24000.0, 100) == 23900.0
    assert lv.nearest_other(23960.0, 24180.0, -1, 24000.0, 50) == 23950.0


def day(i, spot, level, turns):
    """A walk up to `level`, then 60 points back (a turn) or 60 through."""
    end = level - 60 if turns else level + 60
    path = np.r_[np.linspace(spot, level, 40), np.linspace(level, end, 40)[1:]]
    return {"date": str(i), "spot": spot, "levels": {"call": level}, "high": path, "low": path,
            "minute": np.arange(len(path)) + lv.ENTRY}


def test_levels_that_really_turn_price_stand_out():
    rng = np.random.default_rng(1)
    days = []
    for i in range(60):
        spot = 24000.0 + 7 * i
        level = float(np.ceil(spot / 50) * 50 + 50 * rng.integers(1, 5))
        # The price turns at the level; an ordinary strike short of it is passed straight through.
        days.append(day(i, spot, level, True))
    out = lv.study(days, draws=50)
    figure = out["moves"]["30"]
    assert out["levels"] == 60 and figure["touched"] == 60 and figure["turn_rate"] == 1.0
    assert figure["any_strike"]["turn_rate"] < 0.5 and figure["any_strike"]["chance_of_luck"] < 0.05
    assert figure["equally_round"]["turn_rate"] < 0.6


def test_no_decided_outcome_gives_no_figure_instead_of_a_small_chance_of_luck():
    days = [day(i, 24010.0, 24500.0, True) for i in range(3)]
    for d in days:
        d["high"] = d["low"] = np.full(len(d["minute"]), 24010.0)     # never reaches anything
    figure = lv.study(days, draws=5)["moves"]["30"]
    assert figure["turn_rate"] is None and figure["any_strike"] is None and figure["equally_round"] is None


class Store:
    def __init__(self, files):
        self.files = files

    def list(self, prefix):
        return [(k, len(v)) for k, v in self.files.items() if k.startswith(prefix)]

    def get(self, key):
        return self.files[key]


class Fake:
    def __init__(self, bars, files):
        self.bars, self.store = bars, Store(files)

    def read_bars(self, *a, **k):
        return self.bars


def stamp(d, minute):
    return datetime(d.year, d.month, d.day, 3, 45, tzinfo=timezone.utc) + timedelta(minutes=minute)


def test_levels_come_from_the_previous_close_and_no_later_day_is_read():
    one, two, three = date(2025, 7, 10), date(2025, 7, 11), date(2025, 7, 14)
    ts = [stamp(d, m) for d in (one, two) for m in range(375)]
    flat = [24010.0] * len(ts)
    bars = pa.table({"ts": pa.array(ts, pa.timestamp("s", tz="UTC")), "open": flat, "high": flat, "low": flat})
    # 24100 leads at the previous close; 24300 only during the session itself and after the last day asked for.
    rows = [(one, 370, 24100.0, "C", 9.0), (one, 370, 24300.0, "C", 1.0), (two, 1, 24300.0, "C", 99.0),
            (one, 100, 23900.0, "P", 4.0), (three, 1, 24500.0, "C", 500.0)]
    buffer = io.BytesIO()
    pq.write_table(pa.table({"ts": pa.array([stamp(d, m) for d, m, *_ in rows], pa.timestamp("s", tz="UTC")),
                             "strike": [r[2] for r in rows], "right": [r[3] for r in rows],
                             "open_interest": [r[4] for r in rows]}), buffer)
    lake = Fake(bars, {"options/market=nse/underlying=NIFTY/expiry=2025-07-17/data.parquet": buffer.getvalue()})
    days, dropped = lv.sessions(lake, one, two)
    assert [d["date"] for d in days] == ["2025-07-11"] and days[0]["levels"] == {"call": 24100.0, "put": 23900.0}
    assert days[0]["spot"] == 24010.0 and not any(dropped.values())
    short = pa.table({"ts": pa.array(ts[:-1], pa.timestamp("s", tz="UTC")), "open": flat[:-1], "high": flat[:-1],
                      "low": flat[:-1]})
    days, dropped = lv.sessions(Fake(short, lake.store.files), one, two)     # no 15:29 bar
    assert not days and dropped["no Nifty prices"] == 1
