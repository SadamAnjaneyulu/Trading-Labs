"""engine.groww_sensex: ask for every Sensex strike around where the index traded, and the missing minutes."""
import json
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq

from engine import groww_sensex as gs
from engine.lake import BARS_SCHEMA, OPTIONS_SCHEMA, _parquet_bytes
from tests.test_groww_history import api, fake, lake  # noqa: F401  (fixtures)

IST = timezone(timedelta(hours=5, minutes=30))
EXPIRY, DAY = date(2026, 1, 8), date(2026, 1, 8)
OPTIONS = f"options/market=bse/underlying=SENSEX/expiry={EXPIRY}/data.parquet"
SPOT = "bars/market=bse/symbol=SENSEX/timeframe=1m/year=2026/data.parquet"


def _ts(day, minute):
    return (datetime(day.year, day.month, day.day, 9, 15, tzinfo=IST) + timedelta(minutes=minute)).astimezone(
        timezone.utc)


def setup(lake, spot_minutes=375):
    bars = [{"ts": _ts(DAY, m), "session_date": DAY, "open": 80000.0, "high": 80100.0, "low": 79900.0,
             "close": 80000.0, "volume": 0.0, "open_interest": None} for m in range(spot_minutes)]
    lake.store.put(SPOT, _parquet_bytes(pa.Table.from_pylist(bars, schema=BARS_SCHEMA)))
    one = {"ts": _ts(DAY, 0), "expiry": EXPIRY, "strike": 80000.0, "right": "C", "open": 1.0, "high": 1.0,
           "low": 1.0, "close": 1.0, "volume": 1.0, "open_interest": 1.0, "iv": None, "underlying_price": None}
    lake.store.put(OPTIONS, _parquet_bytes(pa.Table.from_pylist([one], schema=OPTIONS_SCHEMA)))


def asked(fake):
    return [q["groww_symbol"] for kind, q in fake.calls if kind == "candles"]


def test_every_strike_around_the_index_that_is_not_stored_is_asked_for_by_name(lake, api, fake):
    setup(lake)
    wanted = gs.wanted_strikes(lake, set(), date(2026, 1, 9), 2026)
    names = set(wanted[("SENSEX", str(EXPIRY))])
    assert "BSE-SENSEX-08Jan26-80000-PE" in names and "BSE-SENSEX-08Jan26-80000-CE" not in names
    strikes = {int(n.split("-")[-2]) for n in names}
    assert min(strikes) == 77600 and max(strikes) == 82500           # 3% below the low to 3% above the high
    assert all(s % 100 == 0 for s in strikes)


def test_fill_merges_what_groww_has_and_counts_the_holes_before_and_after(lake, api, fake):
    setup(lake, spot_minutes=300)
    api.today = date(2026, 1, 9)
    at_the_index = lambda r: [r[0], 80000.0, 80100.0, 79900.0, 80000.0, *r[5:]] if r[1] else r
    fake.edit = lambda symbol, rows: [at_the_index(r) for r in rows] if symbol == "BSE-SENSEX" else rows
    report = gs.fill(lake, api, 2026, log=lambda *_: None)
    assert report["before"]["spot_days_short"] == 1 and report["before"]["strikes_missing"] > 0
    assert report["options"]["contracts_with_rows"] == report["before"]["strikes_missing"]
    assert report["after"]["strikes_missing"] == 0
    assert "BSE-SENSEX" in asked(fake)
    rows = pq.read_table(pa.BufferReader(lake.store.get(OPTIONS))).to_pylist()
    assert {(r["strike"], r["right"]) for r in rows} >= {(80000.0, "C"), (80000.0, "P"), (77600.0, "C")}


def test_the_check_says_how_many_expiry_days_have_the_money_strike_priced(lake, api, fake):
    setup(lake)
    got = gs.check(lake, date(2026, 1, 9), 2026)
    # only the 80000 call is stored, from 9:15, so the straddle cannot be priced
    assert got["expiries"] == 1 and got["expiry_days_straddle_priced"] == 0


def _bars(lake, symbol, day, minutes):
    rows = [{"ts": _ts(day, m), "session_date": day, "open": 80000.0, "high": 80100.0, "low": 79900.0,
             "close": 80000.0, "volume": 1.0, "open_interest": None} for m in range(minutes)]
    lake.store.put(f"bars/market=bse/symbol={symbol}/timeframe=1m/year={day.year}/data.parquet",
                   _parquet_bytes(pa.Table.from_pylist(rows, schema=BARS_SCHEMA)))


def test_the_nearest_future_of_each_day_is_counted_apart_from_the_far_ones(lake):
    setup(lake)
    _bars(lake, "SENSEX_FUT_2026-01-29", DAY, 370)
    _bars(lake, "SENSEX_FUT_2026-02-26", DAY, 275)
    got = gs.check(lake, date(2026, 1, 9), 2026)
    assert got["futures_minutes_missing"] == 105
    assert got["near_future"] == {"days": 1, "days_short": 1, "minutes_missing": 5, "days_without": 0,
                                  "worst": {str(DAY): 5}}


def test_a_day_with_no_future_expiring_within_five_weeks_is_counted_as_without_one(lake):
    setup(lake)
    _bars(lake, "SENSEX_FUT_2026-02-26", DAY, 375)
    got = gs.check(lake, date(2026, 1, 9), 2026)
    assert got["near_future"] == {"days": 1, "days_short": 0, "minutes_missing": 0, "days_without": 1, "worst": {}}


FUT = "BSE-SENSEX-{}-FUT"


def test_a_month_with_no_stored_future_is_asked_for_by_name(lake, api, fake):
    setup(lake)
    api.today = date(2026, 1, 9)
    gs.fill_bars(lake, api, 2026, log=lambda *_: None)
    assert FUT.format("08Jan26") in asked(fake)
    assert gs.check(lake, api.today, 2026)["near_future"]["days_without"] == 0


def test_days_before_a_stored_future_begins_are_asked_for_too(lake, api, fake):
    setup(lake)
    api.today, earlier = date(2026, 1, 9), date(2026, 1, 7)
    spot = pq.read_table(pa.BufferReader(lake.store.get(SPOT))).to_pylist()
    spot += [{**r, "ts": r["ts"] - timedelta(days=1), "session_date": earlier} for r in spot]
    lake.store.put(SPOT, _parquet_bytes(pa.Table.from_pylist(spot, schema=BARS_SCHEMA)))
    _bars(lake, "SENSEX_FUT_2026-01-29", DAY, 375)
    report = gs.fill_bars(lake, api, 2026, log=lambda *_: None)
    assert report["minutes_added"] > 0 and FUT.format("29Jan26") in asked(fake)
    assert FUT.format("08Jan26") not in asked(fake)            # January already has its monthly contract


def test_the_check_lists_each_future_with_how_full_its_days_are(lake):
    setup(lake)
    _bars(lake, "SENSEX_FUT_2026-01-29", DAY, 370)
    got = gs.check(lake, date(2026, 1, 9), 2026)
    assert got["future_series"] == {"2026-01-29": {"first": str(DAY), "last": str(DAY), "days": 1,
                                                   "median_minutes": 370, "full_days": 0}}
