from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa
import pytest

from engine import day_study as ds
from engine import straddle_study as st

DAY = date(2025, 7, 15)


def table(rows):
    """(minute after 09:15, strike, right, open, close) as stored option bars of DAY."""
    start = datetime.combine(DAY, datetime.min.time(), timezone.utc) + timedelta(seconds=ds.OPEN_UTC)
    return pa.table({"ts": pa.array([start + timedelta(minutes=r[0]) for r in rows], pa.timestamp("us", tz="UTC")),
                     "strike": [float(r[1]) for r in rows], "right": [r[2] for r in rows],
                     "open": [float(r[3]) for r in rows], "close": [float(r[4]) for r in rows]})


def test_the_trade_uses_the_strike_and_minutes_of_the_rules():
    rows = []
    for strike in (24900, 25000, 25100):
        for right in "CP":
            rows += [(359, strike, right, 80, 70), (4, strike, right, 99, 100), (5, strike, right, 101, 102),
                     (360, strike, right, 1, 1), (200, strike, right, 90, 90)]
    chain = st.quotes(table(rows))[(DAY - date(1970, 1, 1)).days]
    got = st.straddle(chain, 25030.0)
    assert got == {"strike": 25000.0, "known": 200.0, "entry": 202.0, "exit": 140.0}    # the 15:15 bar closes after 15:15


def test_a_leg_with_no_price_at_entry_drops_the_day():
    rows = [(4, 25000, "C", 9, 9), (5, 25000, "C", 9, 9), (4, 25000, "P", 9, 9), (6, 25000, "P", 9, 9)]
    assert st.straddle(st.quotes(table(rows))[(DAY - date(1970, 1, 1)).days], 25000.0) is None


def test_implied_variance_is_a_day_of_the_straddle():
    one = st.implied(200.0, 25000.0, date(2025, 7, 15), date(2025, 7, 15))
    assert one == pytest.approx(0.01 ** 2)
    assert st.implied(200.0, 25000.0, date(2025, 7, 11), date(2025, 7, 15)) == pytest.approx(one / 3)


def test_charges_are_in_points():
    fees = (80 / 65 + 0.0003563 * 500) * 1.18
    assert st.charges(300.0, 200.0) == pytest.approx(fees + 0.45 + 0.006, rel=1e-6)


def test_the_signal_uses_only_earlier_days():
    ratio = np.random.default_rng(1).lognormal(0, 0.3, 80)
    says = st.signal(ratio)
    assert np.isnan(says[: st.WARM]).all() and set(says[st.WARM:]) <= {-1.0, 0.0, 1.0}
    changed = ratio.copy()
    changed[50:] *= 10
    np.testing.assert_array_equal(st.signal(changed)[:50], says[:50])


def made_up(edge):
    """Days where the straddle loses value when the forecast is low against the price, if edge is above zero."""
    rng = np.random.default_rng(2)
    out, today = [], date(2025, 7, 10)
    while len(out) < 160:
        today += timedelta(days=1)
        if today.weekday() >= 5:
            continue
        model = 0.008 ** 2 * rng.lognormal(0, 0.5)
        move = edge * (np.log(model / 0.008 ** 2)) * 60 + rng.normal(0, 25)
        out.append({"today": today, "expiry": today, "spot": 25000.0, "model": model, "recent": 0.008 ** 2 * rng.lognormal(0, 0.5),
                    "known": 160.0, "entry": 160.0, "exit": 160.0 + move})
    return out


def test_a_planted_edge_passes_and_the_rival_without_it_does_not():
    out = st.study(made_up(1.0))
    for side in ("sell", "buy"):
        assert out["model_slip_1"][side]["test"]["passes"], side
        assert not out["recent_slip_1"][side]["test"]["passes"], side
    assert out["signal_days"] == 140


def test_no_edge_does_not_pass_and_slippage_costs_four_points_a_trade():
    out = st.study(made_up(0.0))
    assert not out["model_slip_1"]["sell"]["test"]["passes"] and not out["model_slip_1"]["buy"]["test"]["passes"]
    a, b = (out[f"model_slip_{s}"]["sell"]["signal"] for s in (0, 2))
    assert a["return_points"] - b["return_points"] == pytest.approx(8 * a["trades"])


class Store:
    def __init__(self, files):
        self.files = files

    def list(self, prefix):
        return [(k, len(v)) for k, v in self.files.items() if k.startswith(prefix)]

    def get(self, key):
        return self.files.get(key)


def test_nifty_bars_are_not_asked_for_after_march():
    asked = []

    class Lake:
        store = Store({})

        def read_bars(self, market, symbol, tf, start, end, hours=None):
            asked.append(end)
            raise StopIteration

    with pytest.raises(StopIteration):
        st.rows(Lake())
    assert asked == ["2026-03-31T23:59:00+00:00"]


def test_expiries_are_found_in_a_local_lake(tmp_path, monkeypatch):
    from engine.store import LocalStore
    store = LocalStore(str(tmp_path))
    store.put("options/market=nse/underlying=NIFTY/expiry=2025-07-17/data.parquet", b"x")
    seen = []
    monkeypatch.setattr(st, "forecasts", lambda d, vix: {})
    monkeypatch.setattr(st.ds, "to_days", lambda bars: ds.Days([date(2025, 7, 15)], *[np.ones((1, 75))] * 4, np.array([75])))

    class Lake:
        def read_bars(self, *a, **k):
            return pa.table({"ts": pa.array([], pa.timestamp("us", tz="UTC")), "close": pa.array([], pa.float64()),
                             "session_date": pa.array([], pa.date32())})

    lake = Lake()
    lake.store = store
    monkeypatch.setattr(st.pq, "read_table", lambda *a, **k: seen.append(1) or table([(5, 25000, "C", 1, 1)]))
    out, dropped = st.rows(lake)
    assert seen and dropped["no expiry"] == 0
