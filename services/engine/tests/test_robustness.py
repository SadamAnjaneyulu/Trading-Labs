"""The two robustness checks: nearby settings, and the same rule on other indices."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine.backtest import Bars
from engine.lake import BARS_SCHEMA
from engine.robustness import nearby_settings, neighbours, other_indices
from test_golden import EX, random_walk

NO_EXITS = {"stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True}
MA = {"fast": 5, "slow": 20, "direction": "both"} | NO_EXITS
SLOT = {"entry_time": "14:35", "tz": "UTC", "hold_bars": 10, "direction": "long"} | NO_EXITS


def trend(step: float, sessions: int = 40, per: int = 30) -> Bars:
    """Every bar moves by `step` points, so a long trade makes or loses money for certain."""
    ts, sd, o, h, l, c = [], [], [], [], [], []
    px, day = 20_000.0, date(2024, 1, 1)
    for _ in range(sessions):
        day += timedelta(days=1 if day.weekday() < 4 else 3)
        for i in range(per):
            op, cl = px, px + step
            ts.append(datetime(day.year, day.month, day.day, 14, 30, tzinfo=timezone.utc) + timedelta(minutes=i))
            sd.append(day)
            o.append(op); c.append(cl); h.append(max(op, cl)); l.append(min(op, cl))
            px = cl
    t = pa.table({"ts": ts, "session_date": sd, "open": o, "high": h, "low": l, "close": c,
                  "volume": [1.0] * len(o), "open_interest": [None] * len(o)}, schema=BARS_SCHEMA)
    return Bars.from_table(t)


def moves(template, params, **kw):
    return {(k, v) for k, v, _ in neighbours(template, params, **kw)}


def test_a_version_alone_moves_each_number_by_a_tenth():
    assert moves("ma_cross", MA) == {("fast", 4), ("fast", 6), ("slow", 18), ("slow", 22)}


def test_each_neighbour_changes_one_setting_only():
    for key, value, p in neighbours("ma_cross", MA):
        assert {k for k in p if p[k] != MA[k]} == {key} and p[key] == value


def test_in_a_grid_the_step_is_the_next_searched_value():
    got = moves("ma_cross", MA, grid=MA | {"fast": [3, 5, 8]})
    assert {("fast", 3), ("fast", 8)} <= got and ("fast", 4) not in got


def test_at_the_edge_of_a_grid_the_same_spacing_carries_on():
    got = moves("ma_cross", MA | {"fast": 8}, grid=MA | {"fast": [3, 5, 8]})
    assert {("fast", 5), ("fast", 11)} <= got


def test_settings_the_engine_would_refuse_are_left_out():
    got = moves("ma_cross", MA | {"fast": 19})
    assert got == {("fast", 17), ("slow", 22)}


def test_exit_values_move_only_when_the_exit_uses_them():
    p = {"range_bars": 6, "direction": "both", "stop_type": "range", "stop_value": 0, "target_type": "r",
         "target_value": 2, "intraday": True}
    assert moves("opening_range_breakout", p) == {("range_bars", 5), ("range_bars", 7), ("target_value", 1.8), ("target_value", 2.2)}


def test_a_clock_time_moves_by_one_bar():
    got = moves("time_slot", SLOT | {"entry_time": "09:30"}, bar_minutes=5)
    assert {("entry_time", "09:25"), ("entry_time", "09:35")} <= got


def test_neighbours_that_all_make_money_pass():
    b = trend(1.0)
    r = nearby_settings("time_slot", SLOT, b, EX, b.session_date[-1])
    assert r["status"] == "pass" and len(r["rows"]) == 4 and all(x["net_pnl"] > 0 for x in r["rows"])
    assert r["checks"] == [{"name": "losing_neighbours", "value": 0, "op": "<=", "limit": 0, "status": "pass"}]


def test_one_neighbour_that_loses_fails():
    b = trend(1.0)
    # Held for 2 bars the trade makes 2 x 2 x 1 - 1.88 - costs of slippage: below zero one bar shorter.
    r = nearby_settings("time_slot", SLOT | {"hold_bars": 2}, b, EX, b.session_date[-1])
    assert r["status"] == "fail" and r["checks"][0]["value"] >= 1


def test_a_clock_time_outside_the_session_is_not_a_neighbour():
    b = trend(1.0)
    r = nearby_settings("time_slot", SLOT | {"entry_time": "14:30"}, b, EX, b.session_date[-1])
    assert {x["value"] for x in r["rows"] if x["setting"] == "entry_time"} == {"14:31"} and r["status"] == "pass"


def test_a_rule_with_nothing_to_move_is_not_a_pass():
    p = {"gap_pct": 0, "mode": "follow", "direction": "both"} | NO_EXITS
    b = random_walk(4, sessions=40, per=20)
    r = nearby_settings("gap", p, b, EX, b.session_date[-1])
    assert r["status"] == "not_measured" and r["rows"] == []


def test_the_nearby_check_never_reads_past_is_end():
    b = random_walk(4, sessions=80, per=20)
    end = b.session_date[59]
    moved = Bars(b.ts, b.session, b.session_date, *(np.where(b.session >= 60, x * 1.5, x) for x in (b.o, b.h, b.l, b.c)))
    assert nearby_settings("ma_cross", MA, b, EX, end) == nearby_settings("ma_cross", MA, moved, EX, end)


def test_other_indices_that_both_make_money_pass():
    b = trend(1.0)
    r = other_indices("time_slot", SLOT, {"BANKNIFTY": (b, EX), "SENSEX": (b, EX)}, b.session_date[-1])
    assert r["status"] == "pass" and [x["index"] for x in r["rows"]] == ["BANKNIFTY", "SENSEX"]


def test_one_losing_index_fails():
    up, down = trend(1.0), trend(-1.0)
    r = other_indices("time_slot", SLOT, {"BANKNIFTY": (up, EX), "SENSEX": (down, EX)}, up.session_date[-1])
    assert r["status"] == "fail" and r["checks"][0]["value"] == 1


def test_an_index_with_too_little_data_is_not_a_pass():
    up, short = trend(1.0), trend(1.0, sessions=1)
    r = other_indices("time_slot", SLOT, {"BANKNIFTY": (up, EX), "SENSEX": (short, EX)}, up.session_date[-1])
    assert r["status"] == "not_measured" and r["rows"][1]["net_pnl"] is None


def test_no_other_index_is_not_a_pass():
    assert other_indices("time_slot", SLOT, {}, date(2024, 3, 1))["status"] == "not_measured"


def test_the_other_index_check_never_reads_past_is_end():
    b = random_walk(4, sessions=80, per=20)
    end = b.session_date[59]
    moved = Bars(b.ts, b.session, b.session_date, *(np.where(b.session >= 60, x * 1.5, x) for x in (b.o, b.h, b.l, b.c)))
    assert other_indices("ma_cross", MA, {"X": (b, EX)}, end) == other_indices("ma_cross", MA, {"X": (moved, EX)}, end)


def test_point_stops_are_flagged_as_not_scaled():
    b = trend(1.0)
    p = SLOT | {"stop_type": "points", "stop_value": 50}
    r = other_indices("time_slot", p, {"SENSEX": (b, EX)}, b.session_date[-1])
    assert "points" in r["note"]
