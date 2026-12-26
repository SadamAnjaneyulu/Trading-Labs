"""Synthetic checks of the forced flow study's calendar and close hedging bookkeeping. No market data."""
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pyarrow as pa

from engine import us_forced_flows as uf


def fake_yahoo(symbol, tries=4):
    rng = np.random.default_rng(abs(hash(symbol)) % 2**32)
    ds, d = [], date(2002, 1, 2)
    while d < date(2026, 12, 20):
        if d.weekday() < 5:
            ds.append(d)
        d += timedelta(days=1)
    if symbol == "^IRX":
        c = np.full(len(ds), 2.0)
        return ds, c, c
    r = rng.normal(0.0003, 0.01, len(ds))
    c = 100 * np.cumprod(1 + r)
    return ds, c, c


def test_daily_runs_and_cuts(monkeypatch):
    monkeypatch.setattr(uf, "yahoo_daily", fake_yahoo)
    out = uf.run_daily()
    names = [k for k in out if "check" not in k]
    assert len(names) == 4 + 8 + 9 + 2
    rf = uf.load_rf()
    es = uf.load_daily("ES", rf)
    assert es.dates[-1] < uf.CUT_US
    gc = uf.load_daily("GC", rf)
    assert gc.dates[-1] < date(2020, 1, 1)


def test_settlement_lag():
    assert uf.settle_lag(date(2010, 1, 29)) == 3
    assert uf.settle_lag(date(2020, 1, 31)) == 2
    assert uf.settle_lag(date(2024, 6, 28)) == 1


def test_month_index_last_day():
    ds = [date(2020, 1, 30), date(2020, 1, 31), date(2020, 2, 3), date(2020, 2, 28), date(2020, 3, 2), date(2020, 3, 31), date(2020, 4, 1)]
    m = uf.month_index(ds)
    assert [ds[x[-1]] for x in m] == [date(2020, 2, 28), date(2020, 3, 31)]


def _tables(n_days=40, drift_last=0.0):
    """Days where price rises steadily; the last 30 minutes copy the day's direction when drift_last > 0."""
    ts, sd, o, c = [], [], [], []
    d = date(2023, 1, 2)
    p = 4000.0
    rng = np.random.default_rng(0)
    k = 0
    while k < n_days:
        if d.weekday() < 5:
            day_sign = 1 if rng.random() > 0.5 else -1
            open_p = p
            for minute in range(9 * 60 + 30, 16 * 60):
                t = datetime(d.year, d.month, d.day, minute // 60, minute % 60, tzinfo=uf.NY).astimezone(timezone.utc)
                step = day_sign * 0.1 if minute < 15 * 60 + 30 else day_sign * drift_last
                ts.append(t); sd.append(d); o.append(p); p += step; c.append(p)
            k += 1
        d += timedelta(days=1)
    t = pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": pa.array(sd, pa.date32()),
                  "open": o, "close": c})
    return t


def test_close_hedging_sign():
    t = _tables(60, drift_last=0.2)
    days = uf.days_from_tables(t, t)
    rows = uf.close_hedging_rows(days)
    res = uf.h1(rows, "ES")
    v = res["versions"]["ES close hedging, entry 15:30 ET, move >= 0.0 x 20 day sd"]
    assert v["gross"]["mean_bps"] > 0
    assert v["metrics"]["win_rate"] == 100.0
    t0 = _tables(60, drift_last=0.0)
    res0 = uf.h1(uf.close_hedging_rows(uf.days_from_tables(t0, t0)), "ES")
    assert abs(res0["versions"]["ES close hedging, entry 15:30 ET, move >= 0.0 x 20 day sd"]["gross"]["mean_bps"]) < 1e-6


def test_exam_reads_only_to_exam_end(monkeypatch):
    monkeypatch.setattr(uf, "yahoo_daily", fake_yahoo)
    out = uf.run_exam()
    assert len(out) == 3
    for v in out.values():
        assert v["held_back_window"]["first_entry"] >= "2025-07-01"
        assert v["held_back_window"]["last_exit"] < "2026-12-24"
