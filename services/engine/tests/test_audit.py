"""engine.audit: each planted fault is found, a clean series is not flagged, and nothing is changed."""
import hashlib
import json
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from engine import audit
from engine.lake import BARS_SCHEMA, OPTIONS_SCHEMA, Lake, _parquet_bytes

IST = timezone(timedelta(hours=5, minutes=30))
D1, D2, D3 = date(2024, 1, 1), date(2024, 1, 2), date(2024, 1, 3)
EXPIRY = date(2024, 1, 4)


def bar(day, minute, price=100.0, volume=10.0, high=None, low=None, oi=None):
    ts = datetime(day.year, day.month, day.day, 9, 15, tzinfo=IST) + timedelta(minutes=minute)
    return {"ts": ts.astimezone(timezone.utc), "session_date": day, "open": price, "high": high or price,
            "low": low or price, "close": price, "volume": volume, "open_interest": oi}


def bars(lake, symbol, rows):
    key = f"bars/market=nse/symbol={symbol}/timeframe=1m/year=2024/data.parquet"
    lake.store.put(key, _parquet_bytes(pa.Table.from_pylist(rows, schema=BARS_SCHEMA)))


def day_of(day, n=375, **kw):
    return [bar(day, m, **kw) for m in range(n)]


def equity(day, symbol, high=100.0, low=100.0, volume=3750.0, prev=100.0, close=100.0):
    return {"session_date": day, "symbol": symbol, "series": "EQ", "prev_close": prev, "open": 100.0, "high": high,
            "low": low, "last": close, "close": close, "average": 100.0, "volume": volume, "turnover_lacs": 1.0,
            "trades": 1.0, "delivery_qty": 1.0, "delivery_pct": 1.0}


def fo(day, strike, kind, high=50.0, low=50.0, volume=5.0, instrument="option"):
    return {"session_date": day, "instrument": instrument, "symbol": "NIFTY", "expiry": EXPIRY, "option_type": kind,
            "format": "udiff", "strike": strike, "open": 50.0, "high": high, "low": low, "close": 50.0,
            "settle": 50.0, "volume": volume, "open_interest": 1.0, "change_in_oi": 0.0, "underlying": 1.0,
            "lot_size": 50.0}


@pytest.fixture
def lake(tmp_path):
    lake = Lake(str(tmp_path))
    bars(lake, "NIFTY", day_of(D1) + day_of(D2) + day_of(D3))
    bars(lake, "GOOD", day_of(D1) + day_of(D2) + day_of(D3))
    # BAD: D2 has no bars at all, D3 is missing 40 minutes, repeats one and has a high the exchange never saw
    broken = day_of(D3, 335)
    broken[0] = bar(D3, 0, high=130.0)
    bars(lake, "BAD", day_of(D1) + broken + [bar(D3, 5)])
    bars(lake, "M_M", day_of(D1) + day_of(D2) + day_of(D3))
    rows = [equity(d, s) for d in (D1, D2, D3) for s in ("GOOD", "BAD", "M&M")]
    rows[-1] = equity(D3, "M&M", prev=50.0)                  # the exchange halved the previous close: a split
    lake.store.put("nse/equity/year=2024/data.parquet", _parquet_bytes(pa.Table.from_pylist(rows)))

    traded = [fo(d, 100.0, k) for d in (D1, D2) for k in ("CE", "PE")] + [fo(D1, 200.0, "CE")]
    traded += [fo(D1, 300.0, "CE", volume=0.0)]              # listed but never traded: not a gap
    lake.store.put("nse/fo_index/year=2024/data.parquet", _parquet_bytes(pa.Table.from_pylist(traded)))
    options = []
    for d in (D1, D2):
        for right in ("C", "P"):
            if d == D2 and right == "P":
                continue                                    # NSE traded it, we have nothing
            b = bar(d, 0, price=50.0)
            options.append({**b, "expiry": EXPIRY, "strike": 100.0, "right": right, "iv": None,
                            "underlying_price": None})
    lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={EXPIRY}/data.parquet",
                   _parquet_bytes(pa.Table.from_pylist(options, schema=OPTIONS_SCHEMA)))
    lake.store.put("groww/ledger.json", json.dumps({
        "stocks/nse/GOOD": {"status": "done", "from": str(D1), "to": str(D3), "rows": 1125, "bad_bars": 0},
        "stocks/nse/GONE": {"status": "done", "from": str(D1), "to": str(D3), "rows": 10, "bad_bars": 0}}).encode())
    return lake


def issues(lake):
    raw = lake.store.get("audit/groww/issues.parquet")
    return {(r["series"], str(r["session_date"]), r["issue"]) for r in
            pq.read_table(pa.BufferReader(raw)).to_pylist()}


def test_planted_faults_are_found(lake):
    audit.run(lake, log=lambda *_: None)
    found = issues(lake)
    assert ("nse/BAD", str(D2), "missing_day") in found
    assert ("nse/BAD", str(D3), "missing_minutes") in found
    assert ("nse/BAD", str(D3), "duplicate_bars") in found
    assert ("nse/BAD", str(D3), "high_mismatch") in found
    assert ("nse/M_M", str(D3), "corporate_action") in found
    assert ("nse/NIFTY/2024-01-04", str(D1), "contract_missing") in found      # the 200 call
    assert ("nse/NIFTY/2024-01-04", str(D2), "contract_missing") in found      # the 100 put
    assert ("stocks/nse/GONE", "None", "file_missing") in found


def test_a_series_that_stops_before_the_download_says_it_reached_is_flagged(lake):
    bars(lake, "GOOD", day_of(D1) + day_of(D2))             # the ledger says GOOD is done to D3
    audit.run(lake, log=lambda *_: None)
    assert ("nse/GOOD", str(D3), "missing_day") in issues(lake)


def test_a_share_on_a_different_scale_is_one_fault_not_two(lake):
    bars(lake, "GOOD", day_of(D1, price=50.0) + day_of(D2) + day_of(D3))
    audit.run(lake, log=lambda *_: None)
    on_d1 = {i for s, d, i in issues(lake) if s == "nse/GOOD" and d == str(D1)}
    assert "price_scale" in on_d1 and not on_d1 & {"high_mismatch", "low_mismatch"}


def test_clean_series_and_untraded_strikes_are_not_flagged(lake):
    out = audit.run(lake, log=lambda *_: None)
    assert not [x for x in issues(lake) if x[0] == "nse/GOOD"]
    assert out["options"]["traded_contract_days"] == 5
    assert out["options"]["missing_contract_days"] == 2


def test_nothing_outside_the_audit_folder_changes(lake):
    def snapshot():
        return {k: hashlib.sha256(lake.store.get(k)).hexdigest()
                for k, _ in lake.store.list("") if not k.startswith("audit/")}
    before = snapshot()
    audit.run(lake, log=lambda *_: None)
    assert snapshot() == before


def test_the_log_holds_no_prices(lake):
    lines = []
    audit.run(lake, log=lambda x: lines.append(str(x)))
    assert "130" not in "\n".join(lines)


def test_the_summary_says_how_big_and_when(lake):
    summary = audit.run(lake, log=lambda *_: None)
    fault = next(v for v in summary["faults"].values() if v["cases"])
    assert fault["top_dates"]
    assert summary["options"]["missing_never_stored"] + summary["options"]["missing_some_days"] == 2
    assert sum(summary["missing_contract_days_by_month"].values()) == 2
    assert all(set(v) >= {"n", "over_0.5pct", "ours_wider"} for v in summary["mismatch_sizes"].values())


def test_an_evening_only_session_is_not_a_missing_day(lake):
    muhurat = [bar(D2, m) for m in range(540, 600)]          # bars from 18:15 only
    bars(lake, "GOOD", day_of(D1) + muhurat + day_of(D3))
    audit.run(lake, log=lambda *_: None)
    assert ("nse/GOOD", str(D2), "missing_day") not in issues(lake)


def test_an_expiry_moved_by_a_holiday_is_matched_to_its_file(lake):
    old = [{**fo(D1, 100.0, "CE"), "expiry": date(2024, 1, 5)}]   # NSE named it the 5th, the file says the 4th
    lake.store.put("nse/fo_index/year=2023/data.parquet", _parquet_bytes(pa.Table.from_pylist(old)))
    summary = audit.run(lake, log=lambda *_: None)
    assert ("nse/NIFTY/2024-01-05", "None", "expiry_missing") not in issues(lake)
    assert summary["expiries_redated"] == {"nse/NIFTY/2024-01-05": "2024-01-04"}


def test_missing_strikes_are_split_by_whether_groww_listed_them(lake):
    lake.store.put(f"groww/contracts/nse/NIFTY/{EXPIRY}.json",
                   json.dumps(["NSE-NIFTY-04Jan24-100-PE", "NSE-NIFTY-04Jan24-200-CE"]).encode())
    bars_only = [o for o in pq.read_table(pa.BufferReader(lake.store.get(
        f"options/market=nse/underlying=NIFTY/expiry={EXPIRY}/data.parquet"))).to_pylist() if o["right"] == "C"]
    lake.store.put(f"options/market=nse/underlying=NIFTY/expiry={EXPIRY}/data.parquet",
                   _parquet_bytes(pa.Table.from_pylist(bars_only, schema=OPTIONS_SCHEMA)))
    options = audit.run(lake, log=lambda *_: None)["options"]
    # both 100 puts and the 200 call were listed by Groww and have no bars
    assert options["missing_listed_by_groww"] == 3 and options["missing_not_listed"] == 0
