"""What the Data page lists: bars series, options expiries, and a bounded answer during a download."""
import json
import time

import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine.api import app
from engine.lake import OPTIONS_SCHEMA, Lake, _parquet_bytes, read_bars_csv


def bars(day):
    return read_bars_csv(f"datetime,open,high,low,close,volume\n{day} 09:15:00,1,2,0.5,1,5\n".encode(), "Asia/Kolkata")


def store_expiry(lake, expiry="2026-01-27"):
    from datetime import date, datetime, timezone
    rows = [(datetime(2026, 1, 20, 4, i, tzinfo=timezone.utc), date.fromisoformat(expiry), k, r, 1.0, 1.0, 1.0, 1.0, v, 0.0, None, None)
            for i, (k, r, v) in enumerate([(100.0, "C", 5.0), (100.0, "C", 7.0), (100.0, "P", None), (110.0, "P", 2.0)])]
    table = pa.Table.from_arrays([pa.array(c).cast(f.type) for c, f in zip(zip(*rows), OPTIONS_SCHEMA)], schema=OPTIONS_SCHEMA)
    lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={expiry}/data.parquet", _parquet_bytes(table))


@pytest.fixture()
def lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    return Lake(str(tmp_path))


def test_holdings_list_bars_and_option_expiries(lake):
    lake.write_bars(bars("2025-01-02"), "nse", "NIFTY", "1m")
    lake.write_bars(bars("2026-01-02"), "nse", "NIFTY", "1m")
    store_expiry(lake)
    got = TestClient(app).get("/lake/holdings").json()
    s = got["series"][0]
    assert (s["symbol"], s["rows"], s["sessions"], s["from_year"], s["to_year"]) == ("NIFTY", 2, 2, 2025, 2026)
    o = got["options"][0]
    assert (o["market"], o["underlying"], o["expiry"]) == ("nse", "NIFTY", "2026-01-27") and o["bytes"] > 0
    assert got["uncounted"] == 0 and got["as_of"]
    assert "from_year" not in lake.coverage()[0]


def test_slow_storage_gives_a_partial_answer_in_time_and_then_the_rest(lake, monkeypatch):
    for i in range(60):
        lake.write_bars(bars("2026-01-02"), "nse", f"S{i:02d}", "1m")
    real = lake.store.get
    monkeypatch.setattr(lake.store, "get", lambda k: (time.sleep(0.2), real(k))[1])
    t = time.monotonic()
    first = lake.holdings(seconds=0.3)
    assert time.monotonic() - t < 2
    assert len(first["series"]) == 60 and 0 < first["uncounted"] < 60
    waiting = next(s for s in first["series"] if s["rows"] is None)
    assert waiting["first"] is None and waiting["bytes"] > 0 and waiting["from_year"] == 2026
    assert lake.holdings(seconds=10)["uncounted"] == 0
    assert all(c["rows"] == 1 for c in lake.coverage())


def test_a_failed_read_is_uncounted_on_the_page_but_an_error_in_coverage(lake, monkeypatch):
    lake.write_bars(bars("2026-01-02"), "nse", "A", "1m")
    real = lake.store.get

    def broken(key):
        if key.endswith("year=2026/stats.json"):
            raise RuntimeError("down")
        return real(key)
    monkeypatch.setattr(lake.store, "get", broken)
    assert lake.holdings()["uncounted"] == 1
    with pytest.raises(RuntimeError):
        lake.coverage()


def test_a_rewritten_partition_is_read_again(lake):
    lake.write_bars(bars("2026-01-02"), "nse", "A", "1m")
    assert lake.coverage()[0]["rows"] == 1
    lake.write_bars(bars("2026-01-05"), "nse", "A", "1m")
    assert lake.coverage()[0]["rows"] == 2


def test_option_expiry_lists_strikes(lake):
    store_expiry(lake)
    c = TestClient(app)
    q = {"market": "nse", "underlying": "NIFTY", "expiry": "2026-01-27"}
    got = c.post("/lake/option-expiry", json=q).json()
    assert got["rows"] == 4 and got["first"].startswith("2026-01-20 04:00")
    assert got["strikes"] == [
        {"strike": 100.0, "call_bars": 2, "call_volume": 12.0, "put_bars": 1, "put_volume": 0.0},
        {"strike": 110.0, "call_bars": 0, "call_volume": 0.0, "put_bars": 1, "put_volume": 2.0}]
    assert c.post("/lake/option-expiry", json={**q, "expiry": "2026-02-03"}).status_code == 404
    assert c.post("/lake/option-expiry", json={**q, "underlying": "../x"}).status_code == 422
    json.dumps(got)
