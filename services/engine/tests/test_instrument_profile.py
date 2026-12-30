"""The instrument profile on a small made-up lake, against figures worked out by hand."""
import io
import json
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import instrument_profile as ip
from engine.lake import BARS_SCHEMA, OPTIONS_SCHEMA, Lake

IST = timezone(timedelta(hours=5, minutes=30))
NY = timezone(timedelta(hours=-5))
DAYS = [d for d in (date(2025, 1, 6) + timedelta(days=n) for n in range(21)) if d.weekday() < 5]


def bars(days, tz, hour, minute, count, level):
    """`count` flat minutes a day at level(day index), the last one 1% higher."""
    ts, day, price = [], [], []
    for i, d in enumerate(days):
        start = datetime(d.year, d.month, d.day, hour, minute, tzinfo=tz)
        for k in range(count):
            ts.append(start + timedelta(minutes=k))
            day.append(d)
            price.append(level(i) * (1.01 if k == count - 1 else 1.0))
    zero = [0.0] * len(ts)
    return pa.table({"ts": pa.array(ts, pa.timestamp("us", tz="UTC")), "session_date": day, "open": price,
                     "high": price, "low": price, "close": price, "volume": zero,
                     "open_interest": pa.nulls(len(ts), pa.float64())}, schema=BARS_SCHEMA)


def option_file(lake, expiry, days):
    rows = []
    for d in days:
        for hhmm, price in (("09:20", 100.0), ("15:24", 40.0)):
            ts = datetime.combine(d, datetime.strptime(hhmm, "%H:%M").time(), tzinfo=IST)
            for right in "CP":
                rows.append({"ts": ts, "expiry": expiry, "strike": 1000.0, "right": right, "open": price,
                             "high": price, "low": price, "close": price, "volume": 1.0, "open_interest": None})
    buf = io.BytesIO()
    pq.write_table(pa.Table.from_pylist(rows, schema=OPTIONS_SCHEMA), buf)
    lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={expiry}/data.parquet", buf.getvalue())


@pytest.fixture(scope="module")
def result(tmp_path_factory):
    lake = Lake(str(tmp_path_factory.mktemp("lake")))
    for market, symbol in (("nse", "NIFTY"), ("nse", "BANKNIFTY"), ("bse", "SENSEX"), ("nse", "INDIAVIX")):
        level = (lambda i: 14.0) if symbol == "INDIAVIX" else (lambda i: 1000.0)
        lake.write_bars(bars(DAYS, IST, 9, 15, 375, level), market, symbol, "1m")
    for symbol in ("ES", "ES_RAW", "NQ", "NQ_RAW"):
        lake.write_bars(bars(DAYS, NY, 9, 30, 700, lambda i: 5000.0), "cme", symbol, "1m")
    # Thursdays 9, 16 and 23 January 2025
    for expiry in (date(2025, 1, 9), date(2025, 1, 16), date(2025, 1, 23)):
        option_file(lake, expiry, [d for d in DAYS if expiry - timedelta(days=6) <= d <= expiry])
    return ip.run(lake, log=lambda *a, **k: None)


def test_day_figures(result):
    n = result["instruments"]["NIFTY"]
    # Each day opens at 1000 and closes at 1010; the close before is 1010, so the gap is -0.990% and the day +0.990%.
    assert n["days"] == len(DAYS) - 1 and n["short_days_left_out"] == 0
    assert n["overall"]["avg_range"] == pytest.approx(10 / 1010 * 100, abs=1e-3)
    assert n["overall"]["avg_abs_gap"] == pytest.approx(10 / 1010 * 100, abs=1e-3)
    assert n["overall"]["avg_change"] == 0.0 and set(n["weekdays"]["all"]) == set(ip.WEEKDAYS)
    assert n["behaviour"]["gaps"]["0.5_to_1"]["filled_same_day_share"] == 100.0
    assert n["vix"]["12_to_15"]["days"] == len(DAYS) - 2


def test_expiry_and_straddle(result):
    n = result["instruments"]["NIFTY"]
    groups = n["expiry"]["by_sessions_left"]
    assert groups["expiry_day"]["days"] == 3 and groups["1_sessions_before"]["days"] == 3
    s = n["straddle"]
    # Sold at 100 + 100, bought back at 40 + 40: 60% of the premium is kept.
    assert s["by_sessions_left"]["expiry_day"]["avg_decay_of_premium_pct"] == 60.0
    assert s["by_sessions_left"]["expiry_day"]["premium_pct_of_index"] == pytest.approx(20.0)
    assert result["instruments"]["SENSEX"]["expiry"] == {"note": "no option expiries stored"}


def test_us_and_links_and_the_output_is_json(result):
    es = result["instruments"]["ES"]
    assert es["days"] == len(DAYS) - 1 and es["expiry"]["monthly_expiry_friday"]["days"] == 1   # 17 January
    assert es["whole_session"]["weekdays"]
    json.dumps(result)


def test_sessions_to_expiry_counts_a_missing_expiry_day():
    days = [date(2025, 1, 6), date(2025, 1, 7), date(2025, 1, 8), date(2025, 1, 10)]
    assert ip.sessions_to_expiry(days, [date(2025, 1, 9)]) == {days[0]: 3, days[1]: 2, days[2]: 1}
    assert ip.sessions_to_expiry(days, [date(2025, 1, 8)]) == {days[0]: 2, days[1]: 1, days[2]: 0}


def test_luck_finds_a_group_that_really_differs():
    rng = np.random.default_rng(1)
    labels = np.tile(np.arange(5), 100)
    values = rng.normal(size=500) + np.where(labels == 2, 1.0, 0.0)
    p = ip.luck(values, labels, shuffles=500)
    assert p["2"] < 0.01 and p["0"] > 0.01


def test_release_days_move_to_the_next_india_session(monkeypatch):
    days = [date(2025, 1, 6) + timedelta(days=n) for n in range(5)]
    d = pd.DataFrame({k: 1.0 for k in ("change", "range", "move", "gap", "range_pts")}, index=days)
    d.loc[days[2], "range"] = 3.0
    monkeypatch.setattr(ip, "releases", lambda: {"cpi": [days[1]], "rbi": [days[1]]})
    out = ip.events(d, india=True)
    assert out["cpi"]["avg_range"] == 3.0 and out["rbi"]["avg_range"] == 1.0 and out["no_release"]["days"] == 3
