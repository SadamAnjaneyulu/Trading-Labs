"""Coinbase spot bars read on demand. Nothing is stored in the lake.

One market looks like an ordinary lake market to every reader (charts, backtests, bulk runs, the agent):

  coinbase    spot pairs as Coinbase writes them, for example BTC-USD

Source: Coinbase Advanced Trade's candles, at most 350 a call. With an Advanced Trade (CDP) API key in
COINBASE_API_KEY_NAME and COINBASE_API_SECRET the signed endpoint is used, which allows about 30 calls a second;
without one the public endpoint, about 10 a second (Coinbase docs and the coinbase-advanced client, read 26 Dec 2026).
The key needs only the view permission and nothing here can place an order.

Rules: only closed bars are returned. A session is one UTC day. Coinbase publishes no candle for a minute without
trades, so those minutes stay missing; nothing is filled in. Finished pages are kept in the temp folder (up to 250 MB)
while the server stays warm, so repeat reads are faster.
"""
from __future__ import annotations

import base64
import json
import os
import re
import secrets
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import urllib3

from .lake import BARS_SCHEMA, LakeError, validate_bars

HOST = "api.coinbase.com"
SIGNED = "/api/v3/brokerage/products/{}/candles"
PUBLIC = "/api/v3/brokerage/market/products/{}/candles"
# timeframe: (seconds, Coinbase's name). Coinbase has no 3 minute bars; the desk builds them from 1 minute ones.
SECONDS = {"1m": (60, "ONE_MINUTE"), "5m": (300, "FIVE_MINUTE"), "15m": (900, "FIFTEEN_MINUTE"),
           "30m": (1800, "THIRTY_MINUTE"), "1h": (3600, "ONE_HOUR"), "4h": (14400, "FOUR_HOUR"), "1d": (86400, "ONE_DAY")}
PAGE = 350                      # candles per call, Coinbase's maximum
FIRST = datetime(2015, 1, 1, tzinfo=timezone.utc)      # Coinbase opened in 2015; nothing earlier exists
WORKERS = 8
CACHE_BYTES = 250_000_000
_PRODUCT = re.compile(r"^[A-Z0-9]{2,10}-[A-Z]{3,5}$")

_proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy")
_http = urllib3.proxy_from_url(_proxy, maxsize=WORKERS) if _proxy else urllib3.PoolManager(maxsize=WORKERS)
_timeout = urllib3.Timeout(connect=10, read=30)
_pace = threading.Lock()
_last_call = [0.0]
_CACHE_LOCK = threading.Lock()


def _key() -> tuple[str, str] | None:
    name, secret = os.environ.get("COINBASE_API_KEY_NAME", "").strip(), os.environ.get("COINBASE_API_SECRET", "")
    return (_unquote(name), secret) if name and secret.strip() else None


def _unquote(text: str) -> str:
    text = text.strip()
    while len(text) >= 2 and text[0] == text[-1] and text[0] in "\"'":
        text = text[1:-1].strip()
    return text


_PEM = re.compile(r"-----BEGIN ([A-Z ]+)-----(.*?)-----END \1-----", re.S)
_KEY_ERROR = ("COINBASE_API_SECRET is not a readable EC private key. Paste the privateKey from the key file Coinbase "
              "gave you, BEGIN and END lines included, for a key made with ECDSA (not Ed25519).")


def private_key(secret: str):
    """The EC private key in COINBASE_API_SECRET, read the way people paste it into Vercel: the PEM with real or
    written out line breaks, line breaks turned into spaces, wrapped in quotes, the whole JSON key file, or the
    base64 body alone. An Ed25519 secret gets its own message, because Advanced Trade takes only ECDSA keys."""
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    text = _unquote(secret)
    if text.startswith("{"):                       # the whole key file Coinbase downloads
        try:
            data = json.loads(text, strict=False)
        except ValueError:
            data = {}
        text = _unquote(str(data.get("privateKey") or data.get("private_key") or data.get("secret") or ""))
    text = _unquote(text.replace("\\r", "").replace("\\n", "\n").replace("\r", ""))
    blocks = _PEM.search(text)
    body = blocks.group(2) if blocks else text
    raw = re.sub(r"\s+", "", body)
    try:
        der = base64.b64decode(raw + "=" * (-len(raw) % 4), validate=True)
    except ValueError:
        raise LakeError(_KEY_ERROR) from None
    if not blocks and len(der) in (32, 64):
        raise LakeError("COINBASE_API_SECRET is an Ed25519 secret, and Coinbase's Advanced Trade takes only ECDSA "
                        "keys. Make a new key in the Coinbase Developer Platform with ECDSA as the signature "
                        "algorithm, then paste its privateKey.")
    try:
        private = serialization.load_der_private_key(der, password=None)     # SEC1 (EC PRIVATE KEY) or PKCS8
    except (ValueError, TypeError):
        raise LakeError(_KEY_ERROR) from None
    if not isinstance(private, ec.EllipticCurvePrivateKey) or private.curve.name != "secp256r1":
        raise LakeError("COINBASE_API_SECRET is a key of another kind, and Coinbase's Advanced Trade takes only "
                        "ECDSA keys. Make a new key with ECDSA as the signature algorithm, then paste its privateKey.")
    return private


def per_second() -> int:
    return 25 if _key() else 8      # under the limits of about 30 signed and 10 public calls a second


def max_rows() -> int:
    """Bars one read may ask for, so it finishes inside a serverless request (about 4 minutes)."""
    return 1_500_000 if _key() else 500_000


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _jwt(path: str, key: tuple[str, str]) -> str:
    """A CDP JWT for one request: ES256, two minutes, as Coinbase's API key docs describe."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

    name, secret = key
    private = private_key(secret)
    now = int(time.time())
    head = {"alg": "ES256", "kid": name, "nonce": secrets.token_hex(16), "typ": "JWT"}
    body = {"sub": name, "iss": "cdp", "nbf": now, "exp": now + 120, "uri": f"GET {HOST}{path}"}
    signing = f"{_b64(json.dumps(head).encode())}.{_b64(json.dumps(body).encode())}"
    r, s = decode_dss_signature(private.sign(signing.encode(), ec.ECDSA(hashes.SHA256())))
    return f"{signing}.{_b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}"


def _wait_turn() -> None:
    with _pace:
        gap = 1 / per_second() - (time.monotonic() - _last_call[0])
        if gap > 0:
            time.sleep(gap)
        _last_call[0] = time.monotonic()


def _get(product: str, name: str, lo: int, hi: int) -> list[dict]:
    """Candles that open in [lo, hi), UNIX seconds, at most PAGE of them."""
    key = _key()
    path = (SIGNED if key else PUBLIC).format(product)
    fields = {"start": str(lo), "end": str(hi - 1), "granularity": name, "limit": str(PAGE)}
    for attempt in range(6):
        _wait_turn()
        headers = {"Accept": "application/json", "User-Agent": "trading-labs"}
        if key:
            headers["Authorization"] = f"Bearer {_jwt(path, key)}"
        try:
            r = _http.request("GET", f"https://{HOST}{path}", fields=fields, headers=headers, timeout=_timeout)
        except urllib3.exceptions.HTTPError:
            time.sleep(min(8, 2 ** attempt))
            continue
        if r.status == 200:
            return [c for c in json.loads(r.data).get("candles", []) if lo <= int(c["start"]) < hi]
        if r.status in (400, 404):
            raise LakeError(f"Coinbase has no pair called {product}. Write it as Coinbase does, for example BTC-USD.")
        if r.status in (401, 403):
            raise LakeError("Coinbase refused the API key in COINBASE_API_KEY_NAME and COINBASE_API_SECRET. "
                            "Check that it is an Advanced Trade key with the view permission.")
        if r.status in (429, 500, 502, 503, 504):
            time.sleep(min(8, 2 ** attempt))
            continue
        raise LakeError(f"Coinbase answered with HTTP {r.status}.")
    raise LakeError("Coinbase's request limit was reached or it could not be reached. Try again in a minute.")


def _cached(product: str, tf: str, lo: int, hi: int, closed: int) -> list[dict]:
    """A page; a whole page whose bars have all closed is kept in the temp folder. A part page never is, because
    a later read asks for more of it under the same name."""
    final = hi <= closed and hi - lo == PAGE * SECONDS[tf][0]
    path = Path(tempfile.gettempdir()) / "coinbase-pages" / f"{product}_{tf}_{lo}.json"
    if final:
        try:
            return json.loads(path.read_bytes())
        except (OSError, ValueError):
            pass
    rows = _get(product, SECONDS[tf][1], lo, hi)
    if final:
        try:
            data = json.dumps(rows).encode()
            with _CACHE_LOCK:
                path.parent.mkdir(exist_ok=True)
                files = sorted((p.stat().st_mtime, p.stat().st_size, p) for p in path.parent.glob("*.json"))
                size = sum(f[1] for f in files) + len(data)
                for _, n, p in files:
                    if size <= CACHE_BYTES:
                        break
                    p.unlink(missing_ok=True)
                    size -= n
                tmp = path.with_suffix(f".{os.getpid()}.{threading.get_ident()}.tmp")
                tmp.write_bytes(data)
                tmp.replace(path)
        except OSError:
            pass                    # the cache only saves time
    return rows


def _table(rows: list[dict]) -> pa.Table:
    if not rows:
        return BARS_SCHEMA.empty_table()
    rows = sorted({int(r["start"]): r for r in rows}.values(), key=lambda r: int(r["start"]))
    ts = pa.array([int(r["start"]) * 1_000_000 for r in rows], pa.int64()).cast(pa.timestamp("us", tz="UTC"))
    col = lambda k: pa.array([float(r[k]) for r in rows], pa.float64())
    return pa.Table.from_arrays([ts, ts.cast(pa.date32()), col("open"), col("high"), col("low"), col("close"), col("volume"),
                                 pa.nulls(len(rows), pa.float64())], schema=BARS_SCHEMA)


def read_bars(market: str, symbol: str, timeframe: str, start: str | None, end: str | None,
              limit: int | None = None, now: datetime | None = None) -> pa.Table:
    """Closed bars with start <= ts < end, oldest first; the first `limit` of them when given."""
    now = now or datetime.now(timezone.utc)
    # Not rewritten here: the desk keys out of sample locks and trial counts by the symbol as written.
    if not _PRODUCT.match(symbol):
        raise LakeError("Coinbase pairs are written in capitals with a dash, for example BTC-USD")
    if timeframe not in SECONDS:
        raise LakeError(f"Coinbase has no {timeframe} bars. Use one of: {', '.join(SECONDS)}; 3m is built from 1m.")
    if not start:
        raise LakeError("Coinbase data is read on demand, so give a start date.")
    seconds = SECONDS[timeframe][0]
    try:
        lo = max(datetime.fromisoformat(start).astimezone(timezone.utc), FIRST)
        asked = datetime.fromisoformat(end).astimezone(timezone.utc) if end else now
    except OverflowError as e:
        raise LakeError("start or end is out of range") from e
    # A bar is closed once its whole interval has passed.
    closed = int(now.timestamp()) // seconds * seconds
    a = -(-int(lo.timestamp()) // seconds) * seconds
    b = min(int(asked.timestamp()), closed)
    if a >= b:
        return BARS_SCHEMA.empty_table()
    expected = (b - a) // seconds
    want = min(expected, limit) if limit else expected
    if want > max_rows():
        raise LakeError(f"about {want:,} bars; one read from Coinbase takes at most {max_rows():,}. "
                        "Narrow the dates or use a longer timeframe.")
    span = PAGE * seconds
    pages = list(range(a // span * span, b, span))      # on a fixed grid, so finished pages can be kept
    page = lambda p: _cached(symbol, timeframe, p, min(p + span, b), closed)
    out: list[dict] = []
    with ThreadPoolExecutor(WORKERS) as pool:
        step = WORKERS * 4 if limit else len(pages)
        for i in range(0, len(pages), step):
            for got in pool.map(page, pages[i:i + step]):
                out += got
            # With a limit, stop once enough bars are in hand. Quiet minutes can leave it short, so only count bars.
            if limit and sum(1 for r in out if int(r["start"]) >= a) >= limit:
                break
    t = _table([r for r in out if a <= int(r["start"]) < b])
    if limit:
        t = t.slice(0, limit)
    return validate_bars(t.combine_chunks())


def check() -> None:
    """Read real Coinbase data: python -m engine.coinbase"""
    now = datetime.now(timezone.utc)
    print(f"key set: {_key() is not None}, {per_second()} calls a second, up to {max_rows():,} bars a read")
    for symbol, tf, days in (("BTC-USD", "1m", 3), ("BTC-USD", "1h", 365), ("ETH-USD", "1d", 4000), ("SOL-USD", "5m", 30)):
        t0 = time.monotonic()
        t = read_bars("coinbase", symbol, tf, (now - timedelta(days=days)).isoformat(), None)
        gaps = 0
        if t.num_rows > 1:
            ts = t["ts"].cast(pa.int64()).combine_chunks()
            gaps = pc.sum(pc.greater(pc.subtract(ts[1:], ts[:-1]), SECONDS[tf][0] * 1_000_000)).as_py()
        print(f"{symbol} {tf}, last {days} days: {t.num_rows:,} bars, {t['ts'][0]} to {t['ts'][-1]}, {gaps} gaps, "
              f"{time.monotonic() - t0:.1f} s", flush=True)
    try:
        read_bars("coinbase", "NOTACOIN-USD", "1h", (now - timedelta(days=2)).isoformat(), None)
        print("NOTACOIN-USD: accepted, which is wrong")
    except LakeError as e:
        print(f"NOTACOIN-USD: refused: {e}")


if __name__ == "__main__":
    check()
