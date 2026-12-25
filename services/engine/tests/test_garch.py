from datetime import date, datetime, time, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import garch as g
from engine import outlook as o
from engine.options import fit_garch

IST = timezone(timedelta(hours=5, minutes=30))


def market(days=420, seed=3, omega=0.05, alpha=0.1, beta=0.85, per_day=75):
    """5 minute bars whose daily variance follows a known GARCH(1,1), in percent squared."""
    rng = np.random.default_rng(seed)
    cols = {k: [] for k in ("ts", "session_date", "open", "high", "low", "close", "volume")}
    price, h, day = 1000.0, omega / (1 - alpha - beta), date(2025, 1, 1)
    made = 0
    while made < days:
        day += timedelta(days=1)
        if day.weekday() > 4:
            continue
        made += 1
        steps = rng.normal(0, np.sqrt(h / per_day), per_day)
        h = omega + alpha * steps.sum() ** 2 + beta * h
        opening = datetime.combine(day, time(9, 15), IST)
        for i, move in enumerate(steps):
            close = price * np.exp(move / 100)
            cols["ts"].append(opening + timedelta(minutes=5 * i))
            cols["session_date"].append(day)
            cols["open"].append(price), cols["close"].append(close)
            cols["high"].append(max(price, close)), cols["low"].append(min(price, close))
            cols["volume"].append(0)
            price = close
    cols["ts"] = pa.array(cols["ts"], pa.timestamp("us", tz="UTC"))
    cols["session_date"] = pa.array(cols["session_date"], pa.date32())
    return o.Sessions(pa.table(cols), 5, day + timedelta(days=1))


@pytest.fixture(scope="module")
def seen():
    s = market()
    return s, g.garch_view(s, 5, False, IST)


def test_one_step_matches_the_worked_example():
    # A 4% drop on a calm 1% day: 0.05 + 0.1 * 16 + 0.85 * 1 = 2.5, so about 1.58% the next day.
    h = g.variances(np.array([-4.0]), {"omega": 0.05, "alpha": 0.1, "beta": 0.85}, 1.0)
    assert h.tolist() == pytest.approx([1.0, 2.5]) and np.sqrt(h[-1]) == pytest.approx(1.58, abs=0.01)


def test_each_day_has_the_forecast_made_before_it(seen):
    s, v = seen
    assert len(v["returns"]) == len(v["sigma"]) == len(v["dates"]) == len(v["slots"]["moves"]) == s.n - 1
    f, x = v["fit"], np.array(v["returns"]) - v["mean"]
    again = np.sqrt(f["omega"] + f["alpha"] * x[:-1] ** 2 + f["beta"] * np.array(v["sigma"][:-1]) ** 2)
    assert again.tolist() == pytest.approx(v["sigma"][1:], abs=2e-3)
    assert v["next"] == pytest.approx(v["ahead"][0], abs=1e-3)


def test_the_parts_of_a_day_add_up_to_its_move(seen):
    s, v = seen
    assert v["slots"]["minutes"] == 25 and len(v["slots"]["from"]) == 15
    assert v["slots"]["from"][0] == "09:15" and v["slots"]["to"][-1] == "15:30"
    whole = 100 * np.log(s.C[1:] / s.O[1:])
    assert np.sum(v["slots"]["moves"], axis=1).tolist() == pytest.approx(whole.tolist(), abs=2e-3)
    # No overnight gap and no drift inside the day here, so 15 equal parts each carry 1/15 of the variance.
    assert v["slot_share"] == pytest.approx(1 / np.sqrt(15), rel=0.06)


def test_a_missing_part_stays_empty():
    s = market(80)
    s.rows[5] = np.delete(s.rows[5], np.arange(5, 10))
    moves = g.slot_moves(s, 5, IST)["moves"]
    assert moves[5][1] is None and moves[5][2] is not None and None not in moves[4]


def test_crypto_days_are_24_hours_of_utc():
    n = 96 * 70
    ts = np.datetime64("2025-01-01T00:00", "us") + np.arange(n) * np.timedelta64(15, "m")
    p = 100 * np.exp(np.cumsum(np.random.default_rng(1).normal(0, 0.001, n)))
    table = pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(ts.astype("datetime64[D]"), pa.date32()),
                      **{k: p for k in ("open", "high", "low", "close")}, "volume": np.ones(n)})
    slots = g.slot_moves(o.Sessions(table, 15, date(2026, 1, 1)), 15, timezone.utc)
    assert slots["minutes"] == 60 and len(slots["from"]) == 24 and slots["from"][13] == "13:00"
    assert all(len(row) == 24 and None not in row for row in slots["moves"])


def test_the_past_check_never_sees_the_day_it_scores():
    r = np.diff(np.log(market(320).C))
    base = g.past_check(r, 252)
    assert base["days"] == len(r) - g.MIN_GARCH_RETURNS
    # A crash on the last day can only be counted on that day.
    r2 = r.copy(); r2[-1] = -0.2
    after = g.past_check(r2, 252)
    assert 0 <= after["garch_outside"] - base["garch_outside"] <= 1
    assert 0 <= after["flat_loss"] - base["flat_loss"] <= 1
    assert g.past_check(r[:g.MIN_GARCH_RETURNS + 5], 252) is None


def test_a_start_near_an_earlier_fit_finds_the_same_fit():
    c = market(400).C
    a = fit_garch(c)
    b = fit_garch(c, 252, (a["omega"] * 1e4, a["alpha"], a["beta"]))
    assert b["next_vol"] == pytest.approx(a["next_vol"], rel=0.01)


def test_too_little_history_says_so():
    with pytest.raises(ValueError, match="needs at least"):
        g.garch_view(market(120), 5, False, IST)


def test_monte_carlo_pictures_hold_every_path():
    v = o.price_monte_carlo(market(300).C, 10, paths=2000, origins=2)
    for m in v["methods"]:
        assert {sum(day) for day in m["density"]} == {2000} and len(m["density"]) == 10
        assert len(m["sample"]) == o.SHOWN and len(m["sample"][0]) == 10
        q = m["quantiles"]
        assert q["end"][50] == pytest.approx(m["end"]["p50"], rel=1e-4)
        assert all(lo <= e <= hi for lo, e, hi in zip(q["low"], q["end"], q["high"]))
    assert len(v["edges"]) == o.STEPS + 1 and v["history"][-1] == pytest.approx(v["close"], rel=1e-5)


def test_har_gives_a_usual_move_beside_garch(seen):
    s, v = seen
    # HAR is fitted on each day's 5 minute moves plus the gap, then scaled to a close to close move.
    assert v["har"] is not None and v["har"] > 0
    assert v["har"] == pytest.approx(v["next"], rel=0.5)
