"""engine.groww_fill: ask Groww by name for what NSE shows traded and the lake lacks, and merge it in."""
import json
from datetime import date

import pyarrow as pa
import pyarrow.parquet as pq

from engine import groww_fill as gf
from engine.lake import BARS_SCHEMA, _parquet_bytes
from tests.test_groww_history import api, fake, lake  # noqa: F401  (fixtures)

EXPIRY = date(2026, 1, 29)
OPTIONS = f"options/market=nse/underlying=NIFTY/expiry={EXPIRY}/data.parquet"


def fo(day, strike, kind, volume=5.0):
    return {"session_date": day, "instrument": "option", "symbol": "NIFTY", "expiry": EXPIRY, "option_type": kind,
            "format": "udiff", "strike": strike, "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0,
            "settle": 11.0, "volume": volume, "open_interest": 1.0, "change_in_oi": 0.0, "underlying": 1.0,
            "lot_size": 50.0}


def nse(lake, rows):
    lake.store.put("nse/fo_index/year=2026/data.parquet", _parquet_bytes(pa.Table.from_pylist(rows)))


def stored(lake):
    t = pq.read_table(pa.BufferReader(lake.store.get(OPTIONS)))
    return {(r["strike"], r["right"], str(r["ts"].date())) for r in t.to_pylist()}


def asked(fake):
    return [q["groww_symbol"] for kind, q in fake.calls if kind == "candles"]


def test_a_traded_strike_that_is_not_stored_is_fetched_by_name_and_merged(lake, api, fake):
    nse(lake, [fo(date(2026, 1, 5), 25000.0, "CE"), fo(date(2026, 1, 6), 25000.0, "CE"),
               fo(date(2026, 1, 5), 26000.0, "PE", volume=0.0)])       # listed but not traded: not asked for
    report = gf.fill_options(lake, api, log=lambda *_: None)
    assert asked(fake) == ["NSE-NIFTY-29Jan26-25000-CE"]
    assert (25000.0, "C", "2026-01-05") in stored(lake)
    assert report["contracts_asked"] == 1 and report["contracts_with_rows"] == 1
    assert any(k.startswith("raw/groww-fill/options/nse/NIFTY/2026-01-29/") for k, _ in lake.store.list(""))


def test_a_second_run_asks_for_nothing_that_is_stored_or_was_empty(lake, api, fake):
    fake.edit = lambda symbol, rows: [] if "26000" in symbol else rows
    nse(lake, [fo(date(2026, 1, 5), 25000.0, "CE"), fo(date(2026, 1, 5), 26000.0, "PE")])
    gf.fill_options(lake, api, log=lambda *_: None)
    fake.calls.clear()
    gf.fill_options(lake, api, log=lambda *_: None)
    assert asked(fake) == []


def test_the_probe_asks_for_a_few_and_writes_nothing(lake, api, fake):
    nse(lake, [fo(date(2026, 1, 5), 24000.0 + 100 * i, "CE") for i in range(40)])
    before = sorted(lake.store.list(""))
    report = gf.probe(lake, api, n=20, log=lambda *_: None)
    assert report == {"asked": 20, "with_rows": 20, "refused": 0}
    assert sorted(lake.store.list("")) == before


def test_missing_days_of_bars_are_asked_for_again_and_merged(lake, api, fake):
    key = "bars/market=nse/symbol=NIFTY/timeframe=1m/year=2026/data.parquet"
    from datetime import datetime, timezone
    old = {"ts": datetime(2026, 1, 5, 3, 45, tzinfo=timezone.utc), "session_date": date(2026, 1, 5), "open": 1.0,
           "high": 1.0, "low": 1.0, "close": 1.0, "volume": 0.0, "open_interest": None}
    lake.store.put(key, _parquet_bytes(pa.Table.from_pylist([old], schema=BARS_SCHEMA)))
    lake.store.put("audit/groww/issues.parquet", _parquet_bytes(pa.Table.from_pylist([
        {"dataset": "indices", "series": "nse/NIFTY", "session_date": date(2026, 1, 6), "issue": "missing_day",
         "detail": 1.0},
        {"dataset": "indices", "series": "nse/FINNIFTY", "session_date": date(2026, 1, 6), "issue": "missing_day",
         "detail": 1.0}])))
    report = gf.fill_days(lake, api, log=lambda *_: None)
    days = set(pq.read_table(pa.BufferReader(lake.store.get(key)))["session_date"].to_pylist())
    assert days == {date(2026, 1, 5), date(2026, 1, 6)}
    assert asked(fake) == ["NSE-NIFTY"] and report["days_filled"] == 1       # FINNIFTY is not wanted
