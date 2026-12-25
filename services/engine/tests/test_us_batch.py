"""Hand uploaded Databento batch zips, built from synthetic DBN files: no network and no real prices."""
import io
import json
import zipfile
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from engine import us_futures as uf
from engine.lake import Lake

db = pytest.importorskip("databento")
import databento_dbn as dbn  # noqa: E402
import zstandard  # noqa: E402

# Year end, so the series has two session years. Chicago is UTC-6 throughout.
DAYS = [date(2025, 12, 29), date(2025, 12, 30), date(2025, 12, 31), date(2026, 1, 2), date(2026, 1, 5), date(2026, 1, 6)]
OLD, NEW, SPREAD_ID = (7, "ESH6"), (9, "ESM6"), (11, "ESH6-ESM6")
GAP = 50.0
VOLUME = dict(zip(DAYS, [(100, 1), (90, 5), (20, 80), (60, 40), (10, 90), (5, 95)]))     # new one leads on 31 Dec


def ns(t: datetime) -> int:
    return int(t.timestamp()) * 1_000_000_000


def seconds(day):
    """Two seconds of one minute at 17:00 the evening before, one second at 10:00 on the day, Chicago time."""
    evening = datetime(day.year, day.month, day.day, 23, tzinfo=timezone.utc) - timedelta(days=1)
    morning = datetime(day.year, day.month, day.day, 16, tzinfo=timezone.utc)
    return evening, evening + timedelta(seconds=30), morning


def record(ident, ts, price, volume):
    px = lambda x: int(round(x * 1e9))
    return bytes(dbn.OHLCVMsg(rtype=dbn.RType.OHLCV_1S, publisher_id=1, instrument_id=ident, ts_event=ns(ts),
                              open=px(price), high=px(price + 1), low=px(price - 1), close=px(price + 0.25), volume=volume))


def write_zip(path, start: datetime, end: datetime, days=DAYS, schema="ohlcv-1s", bump=0.0):
    interval = lambda ident: [SimpleNamespace(start_date=start.date(), end_date=end.date() + timedelta(days=1),
                                              symbol=str(ident))]
    meta = dbn.Metadata(dataset="GLBX.MDP3", start=ns(start), end=ns(end), stype_in=dbn.SType.PARENT,
                        stype_out=dbn.SType.INSTRUMENT_ID, schema=dbn.Schema.OHLCV_1S, symbols=["ES.FUT"],
                        partial=[], not_found=[],
                        mappings=[SimpleNamespace(raw_symbol=s, intervals=interval(i)) for i, s in (OLD, NEW, SPREAD_ID)])
    body = b""
    for n, day in enumerate(days):
        base = 6000.0 + DAYS.index(day) * 10 + bump
        for ts in seconds(day):
            if start <= ts < end:
                old, new = VOLUME[day]
                body += record(OLD[0], ts, base, old) + record(NEW[0], ts, base + GAP, new)
                body += record(SPREAD_ID[0], ts, GAP, 1000)         # must not become a contract
    query = {"dataset": "GLBX.MDP3", "schema": schema, "symbols": ["ES.FUT"], "stype_in": "parent",
             "stype_out": "instrument_id", "start": ns(start), "end": ns(end)}
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("metadata.json", json.dumps({"query": query}))
        z.writestr("condition.json", json.dumps([{"date": "2025-12-31", "condition": "degraded"},
                                                 {"date": "2026-01-02", "condition": "available"}]))
        z.writestr("glbx.ohlcv-1s.dbn.zst", zstandard.ZstdCompressor().compress(meta.encode() + body))


def utc(y, m, d):
    return datetime(y, m, d, tzinfo=timezone.utc)


def test_a_hand_uploaded_batch_becomes_one_second_and_one_minute_series(tmp_path):
    lake, said = Lake(str(tmp_path)), []
    write_zip(tmp_path / "ES Data.zip", utc(2025, 12, 27), utc(2026, 1, 7))
    out = uf.build(lake, ["ES"], log=said.append)["ES"]
    assert out["rolls"] == 1 and out["forced_rolls"] == 0 and out["off_tick_bars"] == 0
    assert out["vendor_flagged_days"] == {"2025-12-31": "degraded"}
    assert out["rows_1s"] == 5 * 3 and out["rows"] == 5 * 2             # the first session only sets the volume

    one, raw = lake.read_bars("cme", "ES", "1s").to_pydict(), lake.read_bars("cme", "ES_RAW", "1s").to_pydict()
    assert sorted(set(one["session_date"])) == DAYS[1:]
    assert lake.years("cme", "ES", "1s") == [2025, 2026]
    assert one["ts"][:2] == [utc(2025, 12, 29) + timedelta(hours=23), utc(2025, 12, 29) + timedelta(hours=23, seconds=30)]
    # old contract through 31 Dec, shifted up by the roll gap; no jump between sessions; spreads left out
    assert [a - b for a, b in zip(one["close"], raw["close"])] == [GAP] * 6 + [0.0] * 9
    assert [one["open"][i] - (6000 + GAP + 10 * n) for n, i in ((1, 0), (2, 3), (3, 6), (4, 9), (5, 12))] == [0.0] * 5
    assert max(raw["volume"]) == 95

    minute = lake.read_bars("cme", "ES", "1m").to_pydict()
    assert minute["ts"][0] == one["ts"][0] and minute["volume"][0] == one["volume"][0] + one["volume"][1]
    assert minute["open"][0] == one["open"][0] and minute["close"][0] == one["close"][1]
    report = json.loads(lake.store.get("raw/us_futures/ES_build.json"))
    assert report["batches"] == ["ES Data.zip"]
    assert not any(str(6000 + GAP)[:3] + "." in line for line in said)   # logs are public: no prices
    assert lake.store.get("ES Data.zip") is not None                     # the upload is left where it was


def test_where_two_zips_overlap_the_earlier_one_is_kept_and_new_days_are_added(tmp_path):
    lake = Lake(str(tmp_path))
    write_zip(tmp_path / "a.zip", utc(2025, 12, 27), utc(2026, 1, 3))
    write_zip(tmp_path / "b.zip", utc(2026, 1, 1), utc(2026, 1, 7), bump=1.0)
    out = uf.build(lake, ["ES"], log=lambda _: None)["ES"]
    assert out["rows_1s"] == 5 * 3
    opens = lake.read_bars("cme", "ES_RAW", "1s").to_pydict()["open"]
    assert opens[6:9] == [6000.0 + 30 + GAP] * 3            # 2 January from the first zip
    assert opens[9:] == [6000.0 + 40 + GAP + 1] * 3 + [6000.0 + 50 + GAP + 1] * 3


def test_a_batch_of_another_kind_is_skipped_and_said_so(tmp_path):
    lake, said = Lake(str(tmp_path)), []
    write_zip(tmp_path / "minutes.zip", utc(2025, 12, 27), utc(2026, 1, 7), schema="ohlcv-1m")
    with pytest.raises(uf.FuturesError, match="upload a batch"):
        uf.build(lake, ["ES"], log=said.append)
    assert any("skipped minutes.zip" in line for line in said)


def test_replacing_a_series_in_parts_drops_old_years(tmp_path):
    lake = Lake(str(tmp_path))
    write_zip(tmp_path / "a.zip", utc(2025, 12, 27), utc(2026, 1, 7))
    uf.build(lake, ["ES"], log=lambda _: None)
    lake.store.delete("a.zip")
    write_zip(tmp_path / "b.zip", utc(2025, 12, 31), utc(2026, 1, 7))
    uf.build(lake, ["ES"], log=lambda _: None)
    assert lake.years("cme", "ES", "1s") == [2026]
