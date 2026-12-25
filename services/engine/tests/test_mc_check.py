from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import mc_check as mc
from engine import morning, options, touch_odds


def minutes_table(n=160, seed=3, start=date(2021, 1, 4)) -> tuple[pa.Table, dict]:
    """Random walk minute bars, 09:15 to 15:29, with wandering size, and a VIX for each day."""
    rng = np.random.default_rng(seed)
    days, d = [], start
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d += timedelta(days=1)
    size = 0.0004 * np.exp(np.clip(np.cumsum(rng.normal(0, 0.1, n)), -1, 1))
    ts, sess, o, h, lo, c = [], [], [], [], [], []
    price = 20000.0
    for i, day in enumerate(days):
        price *= np.exp(rng.normal(0, 0.003))
        base = datetime(day.year, day.month, day.day, 3, 45, tzinfo=timezone.utc)
        for k in range(375):
            op = price
            price *= np.exp(rng.normal(0, size[i]))
            ts.append(base + timedelta(minutes=k)); sess.append(day); o.append(op); c.append(price)
            h.append(max(op, price) * (1 + abs(rng.normal(0, size[i] / 3))))
            lo.append(min(op, price) * (1 - abs(rng.normal(0, size[i] / 3))))
    t = pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(sess, pa.date32()),
                  "open": o, "high": h, "low": lo, "close": c, "volume": np.zeros(len(o))})
    vix = {day: float(12 + 3 * np.sin(i / 9)) for i, day in enumerate(days)}
    return t, vix


@pytest.fixture
def small(monkeypatch):
    """Smaller floors, so a short made up history gets scored."""
    monkeypatch.setattr(morning, "MIN_FIT_DAYS", 40)
    monkeypatch.setattr(touch_odds, "LEAST_DAYS", 30)
    monkeypatch.setattr(options, "MIN_GARCH_RETURNS", 40)
    monkeypatch.setattr(mc, "LEAST_CLOSES", 41)


def test_first_touch_and_target_first():
    running = np.maximum.accumulate(np.array([0.0, 0.001, 0.0005, 0.003, 0.002]))
    assert list(mc.first_index(running, [0.0005, 0.001, 0.0031])) == [1, 1, mc.NEVER]
    assert mc.target_first(2, 5, 0) and not mc.target_first(5, 2, 0)
    assert not mc.target_first(3, 3, 0) and not mc.target_first(3, 3, 1)      # same minute: the stop
    assert not mc.target_first(mc.NEVER, mc.NEVER, 0)


def test_prepare_reads_nothing_after_each_moment(small):
    t, vix = minutes_table()
    first = mc.prepare(t, vix, "NIFTY")
    assert first["asks"], first["dropped"]
    cut = first["asks"][len(first["asks"]) // 2]["t"]
    day = first["sessions"][cut]["day"]
    # Everything after that day changed: what was asked on or before it, and the rivals then, must not move.
    keep = np.array([x <= date.fromisoformat(day) for x in t["session_date"].to_pylist()])
    wild = np.where(keep, 1.0, np.exp(np.random.default_rng(9).normal(0, 0.02, len(keep))))
    changed = t.set_column(t.schema.get_field_index("high"), "high", pa.array(np.asarray(t["high"]) * wild * np.where(keep, 1.0, 1.01)))
    changed = changed.set_column(changed.schema.get_field_index("close"), "close", pa.array(np.asarray(t["close"]) * wild))
    second = mc.prepare(changed, vix, "NIFTY")
    before = lambda got: [a for a in got["asks"] if a["t"] < cut]
    assert before(first) == before(second)


def test_scores_a_perfect_forecast_above_a_coin(small):
    rng = np.random.default_rng(1)
    asks, sims = [], []
    for t in range(200):
        for m in (5, 45):
            p = rng.uniform(0.05, 0.95, 4)
            hit = (rng.uniform(size=4) < p).astype(float).tolist()
            moved = float(rng.normal(0, 0.01))
            asks.append({"t": t, "m": m, "touch_hit": hit[:2], "touch_rival": [0.5, 0.5], "touch_span": list(mc.SPANS),
                         "race_hit": hit[2:], "race_rival": [0.5, 0.5], "moved": moved})
            sims.append({"touch": p[:2].tolist(), "race": p[2:].tolist(), "total": 1e-4,
                         "bands": [-0.01645, -0.00674, 0.00674, 0.01645]})
    got = mc.verdict({"X": mc.score_index(asks, sims)})["X"]
    assert got["touch by 15:30"]["against"]["gain"] > 0
    assert got["target before stop"]["against"]["gain"] > 0
    assert got["close bands"]["90% band"]["happened"] == pytest.approx(0.9, abs=0.05)
