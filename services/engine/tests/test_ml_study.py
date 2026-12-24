"""The next day model study on made up data: no look ahead, the models learn what is there and nothing else."""
import io
from datetime import date, datetime, time, timedelta

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import ml_study as ml
from engine.lake import BARS_SCHEMA, OPTIONS_SCHEMA, Lake
from engine.options import IST, black76


def weekdays(start: date, count: int) -> list[date]:
    out = []
    while len(out) < count:
        if start.weekday() < 5:
            out.append(start)
        start += timedelta(days=1)
    return out


def made_up(n: int, seed: int = 0) -> list[dict]:
    """Sessions already read, with random numbers: nothing predicts anything."""
    rng = np.random.default_rng(seed)
    minute = np.arange(ml.OPEN, ml.SHUT)
    level, days = 20000.0, []
    for day in weekdays(date(2023, 7, 3), n):
        path = level + np.cumsum(rng.normal(0, 4, len(minute)))
        level = path[-1]
        numbers = {name: float(rng.normal(0, 0.01)) for name in ml.FEATURES}
        days.append({"date": day.isoformat(), "minute": minute, "high": path + 3, "low": path - 3, "close": path,
                     "skew": {ml.M920: float(rng.normal(0.1, 0.02)), ml.M1515: float(rng.normal(0.1, 0.02))},
                     "atm": {ml.M920: 0.12, ml.M1515: float(rng.uniform(0.1, 0.15))}, "numbers": numbers})
    return days


def test_a_row_uses_nothing_after_its_1515_and_its_outcome_is_the_next_session():
    days = made_up(90)
    rows, left = ml.table(days)
    assert left["warm up"] == 60 and left["no next session"] == 1 and left["dropped"] == 0
    assert len(rows) == 29
    at = next(i for i, d in enumerate(days) if d["date"] == rows[5]["date"])
    assert rows[5]["points"] == pytest.approx(ml.price(days[at + 1], ml.M1515) - ml.price(days[at], ml.M1515))
    changed = [dict(d) for d in days]
    for d in changed[at + 1:]:
        d["close"], d["high"], d["low"] = d["close"] + 500, d["high"] + 900, d["low"] - 900
        d["skew"], d["atm"] = {ml.M920: 0.5, ml.M1515: 0.6}, {ml.M920: 0.4, ml.M1515: 0.4}
    after = {d["minute"][-1] for d in changed}                       # bars after 15:15 of the day itself
    assert after == {ml.SHUT - 1}
    today = dict(changed[at])
    late = today["minute"] >= ml.M1515
    today["close"], today["high"] = np.where(late, 99999, today["close"]), np.where(late, 99999, today["high"])
    changed[at] = today
    again = ml.table(changed)[0]
    assert again[5]["x"] == rows[5]["x"]
    assert again[5]["points"] != rows[5]["points"]


def test_a_missing_number_drops_the_day_and_is_counted():
    days = made_up(80)
    days[70]["numbers"]["futures premium"] = float("nan")
    rows, left = ml.table(days)
    assert left["dropped"] == 1 and left["missing"]["futures premium"] == 1
    assert days[70]["date"] not in {r["date"] for r in rows}


def test_walk_never_learns_from_the_block_it_forecasts_or_the_session_before_it(monkeypatch):
    monkeypatch.setattr(ml, "TRAIN", 50)
    seen = []

    def model(X, y, new):
        seen.append((X[-1, 0], new[0, 0]))
        return np.zeros(len(new))

    X = np.arange(95, dtype=float).reshape(-1, 1)
    out = ml.walk(X, X[:, 0], model)
    assert seen == [(48, 50), (68, 70), (88, 90)]
    assert np.isnan(out[:50]).all() and np.isfinite(out[50:]).all()


def test_the_models_learn_a_planted_rule_and_noise_does_not_pass_the_luck_check():
    rng = np.random.default_rng(1)
    rows = []
    for i, day in enumerate(weekdays(date(2023, 7, 3), 300)):
        x = rng.normal(0, 1, len(ml.FEATURES))
        points = 100 * np.sign(x[8]) + rng.normal(0, 10)
        rows.append({"date": day.isoformat(), "x": list(x), "points": points, "price": 20000.0,
                     "up": float(np.sign(points)), "size": float(np.where(x[12] > 0, 0.4, -0.4) + rng.normal(0, 0.05))})
    found = ml.learn(rows, shuffles=200)
    for name in ("line", "trees"):
        assert found[f"direction {name}"]["right"] > 0.9 and found[f"direction {name}"]["passes"]
        assert found[f"direction {name}"]["luck"] < 0.02
        assert found[f"size {name}"]["of_plain_error"] < 0.6 and found[f"size {name}"]["passes"]
    for r in rows:
        r["points"] = float(rng.normal(0, 100))
        r["up"], r["size"] = float(np.sign(r["points"])), float(rng.normal(0, 0.3))
    nothing = ml.learn(rows, shuffles=200)
    for name in ("line", "trees"):
        assert nothing[f"direction {name}"]["luck"] > 0.05
        assert nothing[f"size {name}"]["luck"] > 0.05


def test_trades_counts_the_seven_figures():
    got = ml.trades(np.array([100.0, -50.0, 20.0, -80.0]), np.full(4, 1000.0), 8)
    assert got["trades"] == 4 and got["win_rate"] == 0.5 and got["trades_per_session"] == 0.5
    assert got["profit_factor"] == pytest.approx(120 / 130)
    assert got["return"] == pytest.approx(-0.01)
    assert got["max_drawdown"] == pytest.approx(0.11)
    assert got["points"] == pytest.approx(-10)


def test_positions_and_futures_numbers():
    def contract(strike, right, then, now):
        return {"strike": strike, "right": right, "bars": [(ml.M920 - 1, 5.0, then), (ml.M1515 - 1, 5.0, now)]}

    chain = [contract(19800, "P", 100.0, 300.0), contract(19900, "P", 100.0, 100.0),
             contract(20100, "C", 200.0, 150.0), contract(20200, "C", 200.0, 250.0)]
    got = ml.positions(chain, 20000.0)
    assert got["call oi change"] == pytest.approx(0.0) and got["put oi change"] == pytest.approx(1.0)
    assert got["call wall distance"] == pytest.approx(0.01) and got["put wall distance"] == pytest.approx(0.01)
    front = [(ml.M920 - 1, 20040.0, 100.0), (ml.M1515 - 1, 20050.0, 60.0)]
    following = [(ml.M920 - 1, 20100.0, 100.0), (ml.M1515 - 1, 20110.0, 160.0)]
    got = ml.future_numbers([front, following], 20000.0)
    assert got["futures premium"] == pytest.approx(0.0025) and got["futures oi change"] == pytest.approx(0.1)


def test_load_reads_stored_days_and_refuses_locked_ones(tmp_path):
    lake = Lake(str(tmp_path))
    days, expiry = weekdays(date(2023, 7, 3), 2), date(2023, 7, 13)
    stamps = lambda d: [datetime.combine(d, time(9, 15), IST) + timedelta(minutes=m) for m in range(375)]

    def bars(d, price, oi):
        n = 375
        return pa.table({"ts": pa.array(stamps(d), pa.timestamp("us", tz="UTC")), "session_date": pa.array([d] * n, pa.date32()),
                         "open": [price] * n, "high": [price + 1] * n, "low": [price - 1] * n, "close": [price] * n,
                         "volume": [1.0] * n, "open_interest": pa.array([oi] * n, pa.float64())}, schema=BARS_SCHEMA)

    lake.write_bars(pa.concat_tables([bars(d, 20000.0, None) for d in days]), "nse", "NIFTY", "1m")
    lake.write_bars(pa.concat_tables([bars(d, 20050.0, 500.0) for d in days]), "nse", "NIFTY_FUT_2023-07-27", "1m")
    rows = {k: [] for k in ("ts", "session_date", "open", "high", "low", "close", "volume", "open_interest", "strike", "right")}
    for d in days:
        T = (datetime.combine(expiry, time(15, 30), IST) - datetime.combine(d, time(12, 0), IST)).total_seconds() / 31_536_000
        for strike in range(19200, 20850, 50):
            for right in "CP":
                px = float(black76(20010.0, float(strike), T, 0.12, 0.065, right == "C"))
                for ts in stamps(d):
                    for k, v in zip(rows, (ts, d, px, px, px, max(px, 0.05), 1.0, 1000.0, float(strike), right)):
                        rows[k].append(v)
    buffer = io.BytesIO()
    pq.write_table(pa.table({f.name: pa.array(rows[f.name], f.type) for f in OPTIONS_SCHEMA if f.name in rows}), buffer)
    lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={expiry}/data.parquet", buffer.getvalue())
    got = ml.load(lake, days[0], days[1])
    assert [d["date"] for d in got] == [d.isoformat() for d in days]
    first = got[0]
    assert first["atm"][ml.M1515] == pytest.approx(0.12, abs=0.01) and ml.M920 in first["skew"]
    assert first["numbers"]["futures premium"] == pytest.approx(0.0025)
    assert first["numbers"]["call oi change"] == 0 and first["numbers"]["put oi change"] == 0
    assert first["numbers"]["call wall distance"] > 0 and first["numbers"]["put wall distance"] > 0
    with pytest.raises(SystemExit):
        ml.load(lake, days[0], date(2024, 11, 14))
