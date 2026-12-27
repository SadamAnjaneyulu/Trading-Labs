"""engine.clean: a backtest copy with market hours only and one row of facts per series and day. Raw is untouched."""
import hashlib
import json
from datetime import date

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import clean
from engine.lake import Lake, _parquet_bytes
from tests.test_audit import D1, D2, D3, bar, bars, day_of, equity


@pytest.fixture
def lake(tmp_path):
    lake = Lake(str(tmp_path))
    bars(lake, "NIFTY", day_of(D1) + day_of(D2) + day_of(D3))
    early, late = bar(D1, -10, price=1.0), bar(D1, 400, price=999.0)          # outside market hours
    bars(lake, "GOOD", [early] + day_of(D1) + [late] + day_of(D2, 300) + day_of(D3, price=50.0))
    bars(lake, "FINNIFTY", day_of(D1))
    rows = [equity(D1, "GOOD"), equity(D2, "GOOD", high=101.0), equity(D3, "GOOD", prev=50.0, close=50.0,
                                                                       high=50.0, low=50.0)]
    lake.store.put("nse/equity/year=2024/data.parquet", _parquet_bytes(pa.Table.from_pylist(rows)))
    done = {"status": "done", "from": str(D1), "to": str(D3)}
    lake.store.put("groww/ledger.json", json.dumps({
        "indices/nse/NIFTY": done, "indices/nse/FINNIFTY": done, "stocks/nse/GOOD": done}).encode())
    return lake


def read(lake, key):
    return pq.read_table(pa.BufferReader(lake.store.get(key))).to_pylist()


def test_clean_bars_hold_market_hours_only_and_the_source_is_unchanged(lake):
    before = {k: hashlib.sha256(lake.store.get(k)).hexdigest() for k, _ in lake.store.list("")}
    clean.build(lake, log=lambda *_: None)
    got = read(lake, "clean/bars/market=nse/symbol=GOOD/timeframe=1m/year=2024/data.parquet")
    assert len(got) == 375 + 300 + 375 and max(r["high"] for r in got) == 100.0
    assert all(hashlib.sha256(lake.store.get(k)).hexdigest() == v for k, v in before.items())
    assert not any("FINNIFTY" in k for k, _ in lake.store.list("clean/"))       # not wanted by the user


def test_each_day_carries_what_a_backtest_must_know(lake):
    clean.build(lake, log=lambda *_: None)
    days = {(r["symbol"], r["session_date"]): r for r in read(lake, "clean/days.parquet")}
    one, two, three = (days[("GOOD", d)] for d in (D1, D2, D3))
    assert one["missing_minutes"] == 0 and not one["differs_from_nse"] and one["nse_open"] == 100.0
    assert two["missing_minutes"] == 75 and two["differs_from_nse"]              # NSE saw 101, we hold 100
    assert three["split_factor"] == 0.5 and three["price_jump"]                  # halved, and NSE says so
    assert days[("NIFTY", D1)]["nse_open"] is None
