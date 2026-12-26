"""Coinbase on demand, against a simulated candles API."""
import base64
import json
from datetime import datetime, timedelta, timezone

import pyarrow.compute as pc
import pytest

from engine import coinbase
from engine.lake import Lake, LakeError

UTC = timezone.utc
LISTED = datetime(2026, 1, 1, tzinfo=UTC)
NOW = datetime(2026, 1, 3, 12, 0, 30, tzinfo=UTC)


class Api:
    def __init__(self):
        self.calls, self.quiet, self.now = [], set(), NOW

    def request(self, method, url, fields=None, headers=None, **_):
        self.calls.append((url, dict(fields), dict(headers or {})))
        product = url.split("/products/")[1].split("/")[0]
        r = type("R", (), {})()
        if product != "BTC-USD":
            r.status, r.data = 404, b'{"error":"NOT_FOUND"}'
            return r
        g = coinbase.SECONDS[[k for k, v in coinbase.SECONDS.items() if v[1] == fields["granularity"]][0]][0]
        lo, hi = int(fields["start"]), int(fields["end"])
        assert (hi - lo) // g + 1 <= coinbase.PAGE
        rows = []
        for t in range(-(-max(lo, int(LISTED.timestamp())) // g) * g, hi + 1, g):
            if t in self.quiet or t > self.now.timestamp():
                continue        # Coinbase also sends the bar still forming
            p = 100 + (t // 60) % 50
            rows.append({"start": str(t), "low": str(p - 1), "high": str(p + 1), "open": str(p), "close": str(p + 0.5), "volume": "2"})
        r.status, r.data = 200, json.dumps({"candles": rows[::-1]}).encode()      # newest first, as Coinbase sends
        return r


@pytest.fixture
def api(monkeypatch, tmp_path):
    a = Api()
    monkeypatch.setattr(coinbase._http, "request", a.request)
    monkeypatch.setattr(coinbase, "per_second", lambda: 10_000)
    monkeypatch.setattr(coinbase.tempfile, "gettempdir", lambda: str(tmp_path))
    monkeypatch.delenv("COINBASE_API_KEY_NAME", raising=False)
    monkeypatch.delenv("COINBASE_API_SECRET", raising=False)
    return a


def read(tf="1m", start="2025-12-31T00:00:00+00:00", end=None, limit=None, symbol="BTC-USD"):
    return coinbase.read_bars("coinbase", symbol, tf, start, end, limit, now=NOW)


def test_reads_from_the_listing_and_only_closed_bars(api):
    t = read()
    assert t["ts"][0].as_py() == LISTED
    assert t["ts"][-1].as_py() == datetime(2026, 1, 3, 11, 59, tzinfo=UTC)     # 12:00 is still forming
    assert t.num_rows == 2 * 1440 + 720
    first = int(LISTED.timestamp()) // 60 % 50 + 100
    assert t.slice(0, 1).to_pylist()[0] | {"ts": None, "session_date": None} == {
        "ts": None, "session_date": None, "open": first, "high": first + 1, "low": first - 1, "close": first + 0.5, "volume": 2.0, "open_interest": None}
    assert t["session_date"][-1].as_py().isoformat() == "2026-01-03"
    assert read("1d").num_rows == 2                                             # 3 January has not closed
    assert all(f["granularity"] == "ONE_DAY" for _, f, _ in api.calls[-1:])


def test_pages_hold_350_bars_on_a_fixed_grid_and_finished_ones_are_kept(api):
    read()
    n = len(api.calls)
    a, b, span = int(datetime(2025, 12, 31, tzinfo=UTC).timestamp()), int(datetime(2026, 1, 3, 12, tzinfo=UTC).timestamp()), 350 * 60
    assert n == len(range(a // span * span, b, span))
    again = read()
    # Only the page with bars still forming is asked for again.
    assert len(api.calls) == n + 1 and again.num_rows == 2 * 1440 + 720


def test_quiet_minutes_stay_missing_and_a_limit_stops_early(api):
    quiet = int(datetime(2026, 1, 1, 0, 5, tzinfo=UTC).timestamp())
    api.quiet = {quiet}
    t = read(limit=100)
    stamps = [int(x.timestamp()) for x in t["ts"].to_pylist()]
    assert t.num_rows == 100 and quiet not in stamps and stamps[5] - stamps[4] == 120
    assert len(api.calls) <= coinbase.WORKERS * 4


@pytest.mark.parametrize("kw,msg", [
    ({"symbol": "NOPE-USD"}, "no pair called"),
    ({"symbol": "btc-usd"}, "capitals with a dash"),
    ({"symbol": "BTCUSDT"}, "capitals with a dash"),
    ({"tf": "3m"}, "built from 1m"),
    ({"start": None}, "start date"),
    ({"start": "2015-01-01T00:00:00+00:00"}, "Narrow the dates"),
])
def test_refusals(api, kw, msg):
    with pytest.raises(LakeError, match=msg):
        read(**kw)


def test_the_lake_reads_on_demand_and_refuses_to_store(api, monkeypatch, tmp_path):
    real = coinbase.read_bars
    monkeypatch.setattr(coinbase, "read_bars", lambda *a: real(*a, now=NOW))
    lake = Lake(str(tmp_path / "lake"))
    t = lake.resample_bars("coinbase", "BTC-USD", "1m", 15, "2026-01-01", "2026-01-02")
    assert t.num_rows == 96 and pc.sum(t["volume"]).as_py() == 1440 * 2
    with pytest.raises(LakeError, match="never stored"):
        lake.write_bars(t, "coinbase", "BTC-USD", "15m")
    assert lake.coverage() == [] and lake.years("coinbase", "BTC-USD", "1m") == []


def test_a_key_signs_each_call_with_es256(api, monkeypatch):
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature
    private = ec.generate_private_key(ec.SECP256R1())
    pem = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()).decode()
    monkeypatch.setenv("COINBASE_API_KEY_NAME", "organizations/o/apiKeys/k")
    monkeypatch.setenv("COINBASE_API_SECRET", pem.replace("\n", "\\n"))         # as pasted on one line
    read(tf="1h")
    url, _, headers = api.calls[-1]
    assert "/api/v3/brokerage/products/BTC-USD/candles" in url and "/market/" not in url
    token = headers["Authorization"].removeprefix("Bearer ")
    head, body, sig = token.split(".")
    pad = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
    claims = json.loads(pad(body))
    assert json.loads(pad(head))["alg"] == "ES256" and json.loads(pad(head))["kid"] == "organizations/o/apiKeys/k"
    assert claims["iss"] == "cdp" and claims["exp"] - claims["nbf"] == 120
    assert claims["uri"] == "GET api.coinbase.com/api/v3/brokerage/products/BTC-USD/candles"
    raw = pad(sig)
    private.public_key().verify(encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big")),
                                f"{head}.{body}".encode(), ec.ECDSA(hashes.SHA256()))
    assert coinbase.max_rows() == 1_500_000


def test_a_public_read_has_no_key(api):
    read(tf="1h")
    url, _, headers = api.calls[-1]
    assert "/market/products/" in url and "Authorization" not in headers


def _pems():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    private = ec.generate_private_key(ec.SECP256R1())
    sec1 = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL,
                                 serialization.NoEncryption()).decode()
    pkcs8 = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                  serialization.NoEncryption()).decode()
    return private, sec1, pkcs8


def test_key_read_however_it_was_pasted():
    private, sec1, pkcs8 = _pems()
    want = private.private_numbers().private_value
    body = "".join(sec1.strip().splitlines()[1:-1])
    pasted = [
        sec1, pkcs8, sec1.replace("\n", "\\n"), sec1.replace("\n", " "), sec1.replace("\n", "\r\n"),
        f'"{sec1.replace(chr(10), chr(92) + "n")}"', f"'{sec1}'", body,
        json.dumps({"name": "organizations/o/apiKeys/k", "privateKey": sec1}),
        json.dumps({"id": "k", "privateKey": sec1}).replace("\\n", "\n"),
    ]
    for text in pasted:
        assert coinbase.private_key(text).private_numbers().private_value == want, text[:40]


def test_key_messages_say_what_is_wrong():
    import base64
    with pytest.raises(LakeError, match="Ed25519 secret"):
        coinbase.private_key(base64.b64encode(bytes(range(64))).decode())
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ed25519
    ed = ed25519.Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    with pytest.raises(LakeError, match="another kind"):
        coinbase.private_key(ed)
    for junk in ("not a key", "-----BEGIN EC PRIVATE KEY-----\nAAAA\n-----END EC PRIVATE KEY-----"):
        with pytest.raises(LakeError, match="not a readable EC private key"):
            coinbase.private_key(junk)
