"""The Coinbase history loader against a simulated candles API, into a local lake."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from engine import coinbase
from engine.lake import Lake, LakeError

UTC = timezone.utc
LISTED = datetime(2026, 1, 1, tzinfo=UTC)
NOW = datetime(2026, 1, 3, 12, 0, 30, tzinfo=UTC)


class Api:
    def __init__(self):
        self.calls, self.quiet, self.now = [], set(), NOW

    def request(self, method, url, fields=None, **_):
        self.calls.append((url, dict(fields)))
        product = url.split("/products/")[1].split("/")[0]
        r = type("R", (), {})()
        if product != "BTC-USD":
            r.status, r.data = 404, b'{"message":"NotFound"}'
            return r
        g, lo, hi = int(fields["granularity"]), int(fields["start"]), int(fields["end"])
        assert (hi - lo) // g + 1 <= coinbase.PAGE
        rows = []
        for t in range(max(lo, int(LISTED.timestamp())), hi + 1, g):
            if t in self.quiet or t + g > self.now.timestamp():
                continue
            p = 100 + (t // 60) % 50
            rows.append([t, p - 1, p + 1, p, p + 0.5, 2.0])          # time, low, high, open, close, volume
        r.status, r.data = 200, json.dumps(rows[::-1]).encode()      # newest first, as Coinbase sends
        return r


@pytest.fixture
def api(monkeypatch):
    a = Api()
    monkeypatch.setattr(coinbase._http, "request", a.request)
    monkeypatch.setattr(coinbase, "PER_SECOND", 10_000)
    return a


def test_first_update_loads_from_the_listing_and_only_closed_bars(api, tmp_path):
    lake = Lake(str(tmp_path))
    coinbase.update(["BTC-USD"], lake, now=NOW)
    m = lake.read_bars("coinbase", "BTC-USD", "1m")
    assert m["ts"][0].as_py() == LISTED
    assert m["ts"][-1].as_py() == datetime(2026, 1, 3, 11, 59, tzinfo=UTC)     # 12:00 is still forming
    assert m.num_rows == 2 * 1440 + 720
    row = m.slice(0, 1).to_pylist()[0]
    assert (row["open"], row["high"], row["low"], row["close"], row["volume"]) == (100 + (int(LISTED.timestamp()) // 60) % 50, 101 + (int(LISTED.timestamp()) // 60) % 50, 99 + (int(LISTED.timestamp()) // 60) % 50, 100.5 + (int(LISTED.timestamp()) // 60) % 50, 2.0)
    assert m["session_date"][-1].as_py().isoformat() == "2026-01-03"
    assert lake.read_bars("coinbase", "BTC-USD", "1h").num_rows == 2 * 24 + 12
    assert lake.read_bars("coinbase", "BTC-USD", "1d").num_rows == 2      # 3 January has not closed


def test_a_second_update_asks_only_for_new_bars_and_keeps_quiet_minutes_missing(api, tmp_path):
    lake = Lake(str(tmp_path))
    coinbase.update(["BTC-USD"], lake, now=NOW)
    api.calls.clear()
    quiet = int(datetime(2026, 1, 3, 12, 5, tzinfo=UTC).timestamp())
    api.quiet = {quiet}
    later = api.now = NOW + timedelta(minutes=10)
    added = coinbase.update(["BTC-USD"], lake, now=later)
    assert [r["added"] for r in added if r["timeframe"] == "1m"] == [9]
    starts = [int(f["start"]) for _, f in api.calls if f["granularity"] == "60"]
    assert min(starts) == int(datetime(2026, 1, 3, 12, 0, tzinfo=UTC).timestamp())
    stamps = [int(x.timestamp()) for x in lake.read_bars("coinbase", "BTC-USD", "1m")["ts"].to_pylist()]
    assert quiet not in stamps and stamps[-1] == int(datetime(2026, 1, 3, 12, 9, tzinfo=UTC).timestamp())


def test_an_unknown_product_is_refused(api, tmp_path):
    with pytest.raises(LakeError, match="no product called"):
        coinbase.update(["NOPE-USD"], Lake(str(tmp_path)), now=NOW)


def test_a_rate_limit_is_waited_out(monkeypatch):
    replies = iter([429, 200])

    def request(*a, **k):
        r = type("R", (), {})()
        r.status = next(replies)
        r.data = b"[]"
        return r
    monkeypatch.setattr(coinbase._http, "request", request)
    monkeypatch.setattr(coinbase.time, "sleep", lambda s: None)
    assert coinbase._page("BTC-USD", 60, 0, 600) == []
