"""Binance on demand, against a simulated exchange: one bar series served through both the archive and REST."""
import io
import json
import re
import zipfile
from datetime import datetime, timedelta, timezone

import pyarrow.compute as pc
import pytest

from engine import binance
from engine.lake import Lake, LakeError

UTC = timezone.utc
NOW = datetime(2026, 3, 10, 12, 0, 30, tzinfo=UTC)
LISTED = datetime(2025, 11, 15, tzinfo=UTC)


def price(ms: int) -> float:
    return 100 + (ms // 60_000) % 977 / 10


class Exchange:
    def __init__(self):
        self.calls, self.missing, self.unpublished_days, self.outage = [], set(), set(), set()

    def row(self, ms, unit=1):
        p = price(ms)
        return [ms * unit, p, p + 1, p - 1, p + 0.5, 2.5, ms * unit + 1, 1, 1, 1, 1, 0]

    def bars(self, a, b, step, now=NOW):
        a = max(a, int(LISTED.timestamp() * 1000))
        a = -(-a // step) * step
        return [ms for ms in range(a, min(b, int(now.timestamp() * 1000)), step) if ms not in self.outage]

    def get(self, url, fields=None):
        self.calls.append(url if fields is None else ("REST", dict(fields)))
        if fields is not None:
            if fields["symbol"] != "BTCUSDT":
                return 400, json.dumps({"code": -1121, "msg": "Invalid symbol."}).encode()
            step = binance.SECONDS[fields["interval"]] * 1000
            rows = self.bars(int(fields["startTime"]), int(fields["endTime"]) + 1, step)[: int(fields["limit"])]
            return 200, json.dumps([[str(x) if isinstance(x, float) else x for x in self.row(m)] for m in rows]).encode()
        m = re.search(r"/data/(spot|futures/um)/(monthly|daily)/klines/(\w+)/(\w+)/\w+-\w+-([\d-]+)\.zip$", url)
        kind, period, symbol, tf, stamp = m.groups()
        d = datetime.fromisoformat(stamp + ("-01" if period == "monthly" else "")).replace(tzinfo=UTC)
        end = (d.replace(day=28) + timedelta(days=4)).replace(day=1) if period == "monthly" else d + timedelta(days=1)
        if symbol != "BTCUSDT" or end <= LISTED or end > NOW or stamp in self.missing or stamp in self.unpublished_days:
            return 404, b""
        unit = 1000 if kind == "spot" and d.year >= 2025 else 1
        lines = [",".join(map(str, self.row(ms, unit))) for ms in
                 self.bars(int(d.timestamp() * 1000), int(end.timestamp() * 1000), binance.SECONDS[tf] * 1000)]
        if kind != "spot":
            lines.insert(0, "open_time,open,high,low,close,volume,close_time,quote_volume,count,tbv,tbqv,ignore")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("x.csv", "\n".join(lines))
        return 200, buf.getvalue()


@pytest.fixture
def ex(monkeypatch, tmp_path):
    e = Exchange()
    monkeypatch.setattr(binance, "_get", e.get)
    monkeypatch.setattr(binance.tempfile, "gettempdir", lambda: str(tmp_path))
    return e


def read(market="binance", tf="5m", start="2025-12-01T00:00:00+00:00", end=None, limit=None, symbol="BTCUSDT"):
    return binance.read_bars(market, symbol, tf, start, end, limit, now=NOW)


def stamps(t):
    return [int(x.timestamp()) for x in t["ts"].to_pylist()]


def test_spot_joins_archive_and_live_without_a_seam(ex):
    t = read()
    s = stamps(t)
    assert t["ts"][0].as_py() == datetime(2025, 12, 1, tzinfo=UTC)
    # 12:00 bar is still forming at 12:00:30, so 11:55 is the newest closed bar.
    assert t["ts"][-1].as_py() == datetime(2026, 3, 10, 11, 55, tzinfo=UTC)
    assert all(b - a == 300 for a, b in zip(s, s[1:]))
    assert t["open"].to_pylist()[:3] == [price(x * 1000) for x in s[:3]]
    assert t["session_date"][-1].as_py().isoformat() == "2026-03-10"
    assert sum(isinstance(c, str) for c in ex.calls) == 3       # Dec, Jan, Feb


def test_the_forming_bar_is_never_returned(ex):
    day = read(tf="1d", start="2026-03-01T00:00:00+00:00", end="2026-04-01T00:00:00+00:00")
    assert day["ts"][-1].as_py() == datetime(2026, 3, 9, tzinfo=UTC)


def test_a_small_spot_read_uses_the_live_api_only(ex):
    t = read(start="2026-03-10T09:00:00+00:00", end="2026-03-10T10:00:00+00:00")
    assert t.num_rows == 12 and all(c[0] == "REST" for c in ex.calls)


def test_start_before_listing_gives_the_listed_history(ex):
    t = read(start="2015-01-01T00:00:00+00:00", tf="1h")
    assert t["ts"][0].as_py() == LISTED


def test_limit_returns_the_first_rows_and_stops_early(ex):
    t = read(tf="1m", limit=1000)
    assert t.num_rows == 1000 and t["ts"][0].as_py() == datetime(2025, 12, 1, tzinfo=UTC) and len(ex.calls) <= 2
    ex.calls.clear()
    t = read(tf="1m", limit=60_000)
    assert t.num_rows == 60_000 and len(ex.calls) <= 2


def test_limit_is_filled_across_an_outage(ex):
    a = int(datetime(2025, 12, 1, 1, tzinfo=UTC).timestamp() * 1000)
    ex.outage = {a + i * 60_000 for i in range(300)}
    t = read(tf="1m", limit=1000)
    assert t.num_rows == 1000
    assert max(b - x for x, b in zip(stamps(t), stamps(t)[1:])) == 301 * 60      # the gap is kept, not filled


def test_perp_uses_daily_files_for_the_current_month_and_never_the_live_api(ex):
    ex.unpublished_days = {"2026-03-09"}
    t = read("binance-perp")
    assert t["ts"][-1].as_py() == datetime(2026, 3, 8, 23, 55, tzinfo=UTC)
    assert all(isinstance(c, str) for c in ex.calls)


def test_last_month_not_published_yet(ex):
    ex.missing = {"2026-02"}
    for market in ("binance", "binance-perp"):
        s = stamps(read(market))
        assert all(b - a == 300 for a, b in zip(s, s[1:]))


def test_a_hole_in_the_perp_archive_is_an_error(ex):
    ex.unpublished_days = {"2026-03-04"}
    with pytest.raises(LakeError, match="2026-03-04"):
        read("binance-perp")


@pytest.mark.parametrize("kw,msg", [
    ({"symbol": "NOPEUSDT"}, "Check the symbol"),
    ({"symbol": "btcusdt"}, "capitals"),
    ({"tf": "5s"}, "no 5s bars"),
    ({"market": "binance-perp", "tf": "1s"}, "no 1s bars"),
    ({"start": None}, "start date"),
    ({"tf": "1s"}, "Narrow the dates"),
])
def test_refusals(ex, kw, msg):
    with pytest.raises(LakeError, match=msg):
        read(**kw)


def test_future_start_is_empty(ex):
    assert read(start="2027-01-01T00:00:00+00:00").num_rows == 0


def test_finished_months_are_cached_and_the_cache_is_bounded(ex, monkeypatch, tmp_path):
    read(tf="1h", start="2025-12-01T00:00:00+00:00", end="2026-02-01T00:00:00+00:00", market="binance-perp")
    n = len(ex.calls)
    again = read(tf="1h", start="2025-12-01T00:00:00+00:00", end="2026-02-01T00:00:00+00:00", market="binance-perp")
    assert len(ex.calls) == n and again.num_rows == 62 * 24
    monkeypatch.setattr(binance, "CACHE_BYTES", 1)
    read(tf="4h", start="2025-12-01T00:00:00+00:00", end="2026-02-01T00:00:00+00:00", market="binance-perp")
    assert len(list((tmp_path / "binance-months").glob("*.zip"))) <= 2


def test_the_lake_reads_resamples_and_refuses_to_store(ex, monkeypatch, tmp_path):
    real = binance.read_bars
    monkeypatch.setattr(binance, "read_bars", lambda *a: real(*a, now=NOW))
    lake = Lake(str(tmp_path / "lake"))
    t = lake.resample_bars("binance", "BTCUSDT", "1m", 15, "2026-01-01", "2026-01-03")
    assert t.num_rows == 192 and pc.sum(t["volume"]).as_py() == 2880 * 2.5
    with pytest.raises(LakeError, match="never stored"):
        lake.write_bars(t, "binance", "BTCUSDT", "15m")
    assert lake.coverage() == []


@pytest.mark.parametrize("status,msg", [(429, "request limit"), (418, "request limit"), (451, "location"), (503, "503")])
def test_http_refusals_say_why(monkeypatch, status, msg):
    class R:
        headers, data = {}, b""
    R.status = status
    monkeypatch.setattr(binance._http, "request", lambda *a, **k: R)
    with pytest.raises(LakeError, match=msg):
        binance._get("https://x")
