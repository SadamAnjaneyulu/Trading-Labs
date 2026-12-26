import pyarrow as pa
import pytest
from fastapi.testclient import TestClient

from engine.lake import Lake, LakeError, read_bars_csv

CSV = b"""datetime,open,high,low,close,volume
2025-01-02 16:59:00,21000,21005,20995,21002,10
2025-01-02 17:00:00,21002,21010,21000,21008,5
2025-01-02 17:01:00,21008,21012,21001,21003,7
2025-01-03 09:30:00,21100,21120,21090,21110,100
2025-01-03 09:31:00,21110,21130,21105,21125,80
"""


@pytest.fixture
def lake(tmp_path, monkeypatch):
    monkeypatch.setenv("LAKE_ROOT", str(tmp_path))
    return Lake(str(tmp_path))


def test_timezone_and_session_cutover():
    t = read_bars_csv(CSV, "America/Chicago", "17:00")
    ts = [x.isoformat() for x in t["ts"].to_pylist()]
    assert ts[0] == "2025-01-02T22:59:00+00:00"            # 16:59 Chicago (UTC-6) in UTC
    assert [str(d) for d in t["session_date"].to_pylist()] == ["2025-01-02", "2025-01-03", "2025-01-03", "2025-01-03", "2025-01-03"]


def test_write_is_idempotent_and_newest_wins(lake):
    t = read_bars_csv(CSV, "America/Chicago", "17:00")
    lake.write_bars(t, "cme", "MNQ", "1m")
    lake.write_bars(t, "cme", "MNQ", "1m")
    assert lake.read_bars("cme", "MNQ", "1m").num_rows == 5
    fix = read_bars_csv(b"datetime,open,high,low,close,volume\n2025-01-03 09:31:00,21110,21130,21105,21120,90\n", "America/Chicago")
    lake.write_bars(fix, "cme", "MNQ", "1m")
    rows = lake.read_bars("cme", "MNQ", "1m").to_pylist()
    assert len(rows) == 5 and rows[-1]["close"] == 21120 and rows[-1]["volume"] == 90


def test_range_query_and_coverage(lake):
    lake.write_bars(read_bars_csv(CSV, "America/Chicago", "17:00"), "cme", "MNQ", "1m")
    part = lake.read_bars("cme", "MNQ", "1m", start="2025-01-03T00:00:00Z")
    assert part.num_rows == 2
    cov = lake.coverage()
    assert cov[0]["symbol"] == "MNQ" and cov[0]["rows"] == 5 and cov[0]["sessions"] == 2
    assert lake.read_bars("cme", "MES", "1m").num_rows == 0


def test_resample_never_crosses_sessions(lake):
    lake.write_bars(read_bars_csv(CSV, "America/Chicago", "17:00"), "cme", "MNQ", "1m")
    r = lake.resample_bars("cme", "MNQ", "1m", 60).to_pylist()
    # three groups: the 16:59 bar alone (old session), 17:00-17:01, and 09:30-09:31 (16.5 h later)
    assert [(x["open"], x["high"], x["low"], x["close"], x["volume"]) for x in r] == [
        (21000, 21005, 20995, 21002, 10), (21002, 21012, 21000, 21003, 12), (21100, 21130, 21090, 21125, 180)]


def test_bad_bars_rejected(lake):
    bad = read_bars_csv(b"datetime,open,high,low,close,volume\n2025-01-02 10:00,100,99,98,99.5,1\n", "UTC")
    with pytest.raises(LakeError, match="high below"):
        lake.write_bars(bad, "cme", "MNQ", "1m")
    with pytest.raises(LakeError, match="letters"):
        lake.bars_partition("cme", "../etc", "1m", 2025)
    with pytest.raises(LakeError, match="missing columns"):
        read_bars_csv(b"datetime,open,close\n2025-01-02,1,2\n", "UTC")


def test_lake_api(lake):
    from engine.api import app
    c = TestClient(app)
    r = c.post("/lake/ingest", json={"market": "cme", "symbol": "MNQ", "timeframe": "1m", "tz": "America/Chicago",
                                     "session_cutover": "17:00", "csv": CSV.decode()})
    assert r.status_code == 200 and r.json()["rows_by_year"] == {"2025": 5}
    b = c.post("/lake/bars", json={"market": "cme", "symbol": "MNQ", "timeframe": "1m", "limit": 3}).json()
    assert b["rows"] == 3 and b["truncated"] is True and b["columns"]["close"] == [21002, 21008, 21003]
    assert c.get("/lake/coverage").json()["series"][0]["rows"] == 5
    assert c.post("/lake/bars", json={"market": "cme", "symbol": "MNQ", "timeframe": "2m"}).status_code == 422


def test_unconfigured_lake_on_serverless_says_what_is_missing(monkeypatch):
    # On Vercel the default local folder is read only and empty, so reads looked like "no data" and writes failed
    # with a bare 500. The engine now names the missing settings instead.
    from engine.api import app
    monkeypatch.delenv("LAKE_ROOT", raising=False)
    monkeypatch.setenv("VERCEL", "1")
    c = TestClient(app)
    r = c.get("/lake/coverage")
    assert r.status_code == 502 and "LAKE_ROOT" in r.json()["detail"]
    r = c.post("/lake/ingest", json={"market": "cme", "symbol": "MNQ", "timeframe": "1m", "tz": "America/Chicago",
                                     "csv": CSV.decode()})
    assert r.status_code == 502 and "not set up" in r.json()["detail"]


# Two days shaped like Groww rows: pre-open at 09:00 and 09:08, the session from 09:15, a row after the close.
GROWW = ("datetime,open,high,low,close,volume\n" + "".join(
    f"2025-01-0{d} {hm}:00,{o},{o + 1},{o - 1},{o},1\n"
    for d in (2, 3) for hm, o in (("09:00", 50), ("09:08", 60), ("09:15", 100), ("09:16", 101), ("09:20", 105), ("15:29", 110), ("15:30", 900), ("15:45", 950)))).encode()


def test_hours_keep_only_the_exchange_session(lake):
    lake.write_bars(read_bars_csv(GROWW, "Asia/Kolkata"), "nse", "NIFTY", "1m")
    h = "09:15-15:30 Asia/Kolkata"
    assert lake.read_bars("nse", "NIFTY", "1m", hours=h)["open"].to_pylist() == [100, 101, 105, 110] * 2
    # The first 5 minute bar starts at the exchange open, not at the pre-open row.
    r = lake.resample_bars("nse", "NIFTY", "1m", 5, hours=h).to_pylist()
    assert [(x["open"], x["close"]) for x in r[:2]] == [(100, 101), (105, 105)]
    assert lake.resample_bars("nse", "NIFTY", "1m", 5).to_pylist()[0]["open"] == 50
    # A row limit counts the rows that are kept.
    assert lake.read_bars("nse", "NIFTY", "1m", limit=6, hours=h).num_rows == 6
    for bad in ("9:15-15:30 Asia/Kolkata", "15:30-09:15 Asia/Kolkata", "09:15-15:30 Mars/Base", "09:15-15:30"):
        with pytest.raises(LakeError):
            lake.read_bars("nse", "NIFTY", "1m", hours=bad)
    with pytest.raises(LakeError, match="around the clock"):
        lake.read_bars("coinbase", "BTC-USD", "1m", hours=h)


def test_hours_reach_the_research_routes(lake):
    from engine.api import app
    lake.write_bars(read_bars_csv(GROWW, "Asia/Kolkata"), "nse", "NIFTY", "1m")
    c = TestClient(app)
    ex = {"point_value": 1, "contracts": 1, "cost_per_contract": 0, "slippage_points": 0, "intrabar": "stop_first", "capital": 1000}
    q = {"market": "nse", "symbol": "NIFTY", "timeframe": "1m"}
    gap = {"gap_pct": 1.0, "mode": "follow", "direction": "both", "stop_type": "none", "stop_value": 0, "target_type": "none", "target_value": 0, "intraday": True}
    run = lambda **k: c.post("/backtest/run", json={**q, "template": "gap", "params": gap, "execution": ex, **k})
    assert run().json()["bars"] == 16
    r = run(hours="09:15-15:30 Asia/Kolkata")
    assert r.status_code == 200 and r.json()["bars"] == 8
    assert run(hours="nonsense").status_code == 422
    b = c.post("/lake/bars", json={**q, "limit": 100, "resample_minutes": 5, "hours": "09:15-15:30 Asia/Kolkata"}).json()
    assert b["columns"]["open"][0] == 100


def test_the_window_of_a_series_longer_than_one_read(lake, monkeypatch):
    from datetime import datetime, timedelta, timezone

    from engine import api, lake as lake_module
    ts = [datetime(2023, 10, 2, 4, tzinfo=timezone.utc) + timedelta(days=d, minutes=m) for d in range(200) for m in range(4)]
    n = len(ts)
    lake.write_bars(pa.table({"ts": ts, "session_date": [t.date() for t in ts], "open": [10.0] * n, "high": [11.0] * n, "low": [9.0] * n,
                              "close": [10.0] * n, "volume": [1.0] * n, "open_interest": pa.nulls(n, pa.float64())}, schema=lake_module.BARS_SCHEMA), "nse", "X", "1m")
    c = TestClient(api.app)
    ask = {"market": "nse", "symbol": "X", "timeframe": "1m", "max_bars": 400}
    whole = [c.post("/research/window", json={**ask, **more}).json() for more in ({}, {"resample_minutes": 2})]
    assert whole[0]["available"]["bars"] == 800 and whole[0]["bars"] == 400 and whole[1]["bars"] == 400
    monkeypatch.setattr(api, "MAX_BACKTEST_BARS", 500)
    monkeypatch.setattr(lake_module, "MAX_RESAMPLE_SOURCE_ROWS", 500)
    assert [c.post("/research/window", json={**ask, **more}).json() for more in ({}, {"resample_minutes": 2})] == whole
