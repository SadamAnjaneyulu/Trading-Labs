"""Download Groww's minute history into the lake, resumably.

  python -m engine.groww_history check-storage             write, read and delete one small file in the bucket
  python -m engine.groww_history plan --datasets all       list expiries and contracts and count the calls
  python -m engine.groww_history sample                    a few days now and in 2020 into a temp folder, with a report
  python -m engine.groww_history download --datasets all   the real download; run it again to continue or to update
  python -m engine.groww_history rebuild                   remake bars and quality reports from the raw copies

Needs GROWW_API_KEY and GROWW_API_SECRET (the key has to be approved on Groww every day) and the lake settings
from store.py.

What real calls showed on 2026-12-21:
  historical/candles    1 minute rows from 2020, at most 30 days per call, expired futures and options included
  historical/expiries   one year or one month at a time. A whole year sometimes timed out, so months are asked for.
                        Sensex F&O listed nothing for 2020 to 2022
  historical/contracts  every future and option of one expiry
Rows run past market hours (09:00 to 15:59 in 2026). Every row with a price is kept. A stock's pre-open rows can
hold volume and no price; they cannot be bars, stay in the raw copy and are counted as no_price.

Three layers in the bucket:
  raw/groww/<job>/<from>_<to>.jsonl.gz   Groww's answers as received; `rebuild` remakes the rest from these
  bars/...                               clean bars of indices, stocks and futures
  options/market=<m>/underlying=<u>/expiry=<yyyy-mm-dd>/data.parquet    every strike of one expiry
  quality/<job>.json                     what looks wrong, per session date (see quality.py)

groww/ledger.json records what each job covers. A job is recorded only after all of its calls worked and its rows are
stored, so an interrupted run never leaves a hidden gap. Run one download at a time: the ledger has one writer.
"""
from __future__ import annotations

import csv
import gzip
import base64
import hashlib
import hmac
import http.client
import io
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from . import quality
from .dhan_history import (IST, DhanAuthError, DhanError, OutOfBudget, Runner, _good, _last_of_each, _per_day,
                           check_storage, windows)
from .lake import BARS_SCHEMA, OPTIONS_SCHEMA, Lake, _parquet_bytes

API = "https://api.groww.in/v1"
INSTRUMENTS_URL = "https://growwapi-assets.groww.in/instruments/instrument.csv"
LEDGER_KEY = "groww/ledger.json"
UNIVERSE_KEY = "groww/universe.json"
CONTRACTS = "groww/contracts/"
RAW = "raw/groww/"
START = date(2020, 1, 1)                    # where Groww's history begins
TOP_STOCKS = 1000
DATASETS = ("indices", "futures", "stocks", "options",          # the main data, fetched first
            "other-indices", "other-futures", "other-options", "other-stocks")
WINDOW_DAYS, DAILY_DAYS = 30, 180
EMPTY_WINDOWS = 2                           # a contract is walked back until this many windows in a row are empty
INDICES = {"NIFTY": ("nse", "NSE"), "BANKNIFTY": ("nse", "NSE"), "SENSEX": ("bse", "BSE")}
NEAR_DAYS = 10                              # expiries this close run with the past ones
PER_SECOND = 4.5                            # Groww documents 300 calls a minute for market data
# NSE added a closing auction on 2026-08-03 and longer derivative hours; from 2026-12-07 they end at 15:45.
CLOSING_AUCTION, LATE_DERIVATIVES = date(2026, 8, 3), date(2026, 12, 7)


class GrowwError(DhanError):
    pass


class GrowwAuthError(GrowwError, DhanAuthError):
    """The key is not approved or the plan is not active, so no later call can work either."""


APPROVE = ("Groww refused the login. Approve the API key for today on https://groww.in/trade-api/api-keys, check that "
           "the trading API plan is active and that GROWW_API_KEY and GROWW_API_SECRET are right, then run again")


# ---------------------------------------------------------------- API
def _send(method: str, url: str, headers: dict, body: bytes | None) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def _json(raw: bytes) -> dict:
    try:
        out = json.loads(raw)
    except ValueError:
        return {}
    return out if isinstance(out, dict) else {}


def totp_code(secret: str, at: float | None = None) -> str:
    """The six digit code an authenticator app shows for this secret (RFC 6238)."""
    text = "".join(secret.split()).upper()
    key = base64.b32decode(text + "=" * (-len(text) % 8))
    mac = hmac.new(key, int((time.time() if at is None else at) // 30).to_bytes(8, "big"), hashlib.sha1).digest()
    start = mac[-1] & 15
    return f"{(int.from_bytes(mac[start:start + 4], 'big') & 0x7FFFFFFF) % 1_000_000:06d}"


class GrowwApi:
    """Rate limited calls shared by all workers. `send` is replaced in tests."""

    def __init__(self, key: str, secret: str, send=_send, per_second: float = PER_SECOND,
                 max_minutes: float | None = None, sleep=time.sleep, totp: bool = False):
        self._key, self._secret, self._send, self._sleep = key, secret, send, sleep
        self._totp = totp                        # the secret is then a TOTP secret, not the API secret
        self.gap, self._next = 1.0 / per_second, 0.0
        self._base, self.rate_limited = self.gap, 0
        self._lock, self._login = threading.Lock(), threading.Lock()
        self._deadline = time.monotonic() + max_minutes * 60 if max_minutes else None
        self.token: str | None = None
        self.today: date = datetime.now(IST).date()
        self._instruments: bytes | None = None
        self.calls = 0

    @classmethod
    def from_env(cls, **kw) -> "GrowwApi":
        key, secret = (os.environ.get(k, "").strip() for k in ("GROWW_TOTP_TOKEN", "GROWW_TOTP_SECRET"))
        if key and secret:
            return cls(key, secret, totp=True, **kw)
        key, secret = (os.environ.get(k, "").strip() for k in ("GROWW_API_KEY", "GROWW_API_SECRET"))
        if not key or not secret:
            raise GrowwAuthError("set GROWW_API_KEY and GROWW_API_SECRET")
        return cls(key, secret, **kw)

    def instruments(self) -> bytes:
        if self._instruments is None:
            status, _, raw = self._send("GET", INSTRUMENTS_URL, {}, None)
            if status != 200:
                raise GrowwError(f"Groww's instrument list could not be downloaded (HTTP {status})")
            self._instruments = raw
        return self._instruments

    def _token(self, stale: str | None) -> str:
        with self._login:
            if self.token and self.token != stale:
                return self.token
            stamp = str(int(time.time()))
            body = ({"key_type": "totp", "totp": totp_code(self._secret)} if self._totp else
                    {"key_type": "approval", "timestamp": stamp,
                     "checksum": hashlib.sha256((self._secret + stamp).encode()).hexdigest()})
            status, _, raw = self._send("POST", f"{API}/token/api/access", {
                "Authorization": f"Bearer {self._key}", "Content-Type": "application/json",
                "Accept": "application/json"}, json.dumps(body).encode())
            out = _json(raw)
            token = out.get("token") or (out.get("payload") or {}).get("token")
            if status != 200 or not token:
                raise GrowwAuthError(f"{APPROVE} (HTTP {status})")
            self.token = token
            return token

    def _turn(self) -> None:
        with self._lock:
            now = time.monotonic()
            if self._deadline and now >= self._deadline:
                raise _Budget("the time limit for this run is used up")
            self.calls += 1
            at = max(now, self._next)
            self._next = at + self.gap
        if at > now:
            self._sleep(at - now)

    def _slow_down(self) -> None:
        with self._lock:
            self.rate_limited += 1
            self.gap = min(2.0, self.gap * 1.3)

    def _speed_up(self) -> None:
        with self._lock:
            self.gap = max(self._base, self.gap * 0.98)

    def get(self, path: str, params: dict) -> dict | None:
        """The payload, or None when Groww says there is no such thing."""
        url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
        why, renewed, stale = "", False, None
        attempt = 0
        while attempt < 7:
            token = self._token(stale)
            self._turn()
            try:
                status, headers, raw = self._send("GET", url, {
                    "Authorization": f"Bearer {token}", "Accept": "application/json", "X-API-VERSION": "1.0"}, None)
            except (OSError, http.client.HTTPException) as e:  # timeouts, resets, DNS failures, cut off answers
                why = type(e).__name__
            else:
                out = _json(raw)
                code = str((out.get("error") or {}).get("code") or "")
                if status in (401, 403) or code == "GA005":
                    if renewed:             # a fresh token was refused too
                        raise GrowwAuthError(f"{APPROVE} ({code or status})")
                    renewed, stale = True, token
                    continue
                if code == "GA004":
                    return None
                if status == 200 and out.get("status") == "SUCCESS":
                    self._speed_up()
                    return out.get("payload") or {}
                if not (status == 429 or status >= 500 or status == 200 or code in ("GA000", "GA003")):
                    message = str((out.get("error") or {}).get("message") or "")[:200]
                    raise GrowwError(f"Groww refused the request ({code or f'HTTP {status}'}: {message}) "
                                     f"for {path} {params}")
                why = code or f"HTTP {status}"
                if status == 429:
                    self._slow_down()
                    wait = str(headers.get("Retry-After") or "")
                    if wait.isdigit():
                        self._sleep(int(wait))
            attempt += 1
            if attempt < 7:
                self._sleep(min(60, 2 ** attempt))
        raise GrowwError(f"Groww did not answer after 7 tries ({why})")


class _Budget(GrowwError, OutOfBudget):
    pass


# ---------------------------------------------------------------- planning
def _exchange(market: str) -> str:
    return "BSE" if market == "bse" else "NSE"


@dataclass(frozen=True)
class Job:
    dataset: str
    market: str
    symbol: str             # name in the lake
    groww: str              # Groww's symbol; for futures and options the underlying
    segment: str
    expiry: str = ""        # futures and options

    @property
    def key(self) -> str:
        base = f"{self.dataset}/{self.market}/{self.symbol}"
        return f"{base}/{self.expiry}" if self.dataset == "options" else base

    @property
    def exchange(self) -> str:
        return _exchange(self.market)


def parse_instruments(raw: bytes) -> dict[str, str]:
    """{trading symbol: Groww symbol} of NSE company shares. Funds, bonds and SME listings are left out."""
    out: dict[str, str] = {}
    for r in csv.DictReader(io.StringIO(raw.decode("utf-8-sig", "replace"))):
        try:
            if ((r["exchange"], r["segment"], r["instrument_type"]) == ("NSE", "CASH", "EQ")
                    and r["series"] in ("EQ", "BE") and r["isin"].startswith("INE")):
                out[r["trading_symbol"]] = r["groww_symbol"]
        except (KeyError, AttributeError) as e:
            raise GrowwError(f"Groww's instrument list has changed its columns ({e})") from e
    return out


def _instrument_rows(raw: bytes):
    return csv.DictReader(io.StringIO(raw.decode("utf-8-sig", "replace")))


def other_indices(raw: bytes) -> list[tuple[str, str, str]]:
    """(market, symbol, Groww symbol) of every index besides the three main ones."""
    out = {("bse" if r["exchange"] == "BSE" else "nse", r["trading_symbol"], r["groww_symbol"])
           for r in _instrument_rows(raw)
           if r["instrument_type"] == "IDX" and r["exchange"] in ("NSE", "BSE") and r["trading_symbol"] not in INDICES}
    return sorted(out, key=lambda x: (x[0] == "bse", x[1]))


def index_underlyings(raw: bytes) -> dict[str, str]:
    """{underlying: market} of the other indices that have futures or options. Stocks' derivatives are not wanted."""
    rows = list(_instrument_rows(raw))
    indices = {(r["exchange"], r["trading_symbol"]) for r in rows if r["instrument_type"] == "IDX"}
    found = {(r["underlying_symbol"], "bse" if r["exchange"] == "BSE" else "nse") for r in rows
             if r["segment"] == "FNO" and (r["exchange"], r["underlying_symbol"]) in indices
             and r["underlying_symbol"] not in INDICES}
    return dict(sorted(found))


def other_shares(raw: bytes) -> list[tuple[str, str, str]]:
    """(market, symbol, Groww symbol) of NSE company shares, SME shares and ETFs, then shares only BSE lists.

    Bonds, government securities and mutual fund units are left out.
    """
    rows = [r for r in _instrument_rows(raw) if r["segment"] == "CASH" and r["instrument_type"] == "EQ"]
    nse = [r for r in rows if r["exchange"] == "NSE" and r["series"] in ("EQ", "BE", "BZ", "SM", "ST")
           and r["isin"].startswith(("INE", "INF"))]
    listed = {r["isin"] for r in rows if r["exchange"] == "NSE"}
    bse = [r for r in rows if r["exchange"] == "BSE" and r["isin"].startswith("INE") and r["isin"] not in listed]
    return [(m, r["trading_symbol"], r["groww_symbol"]) for m, group in (("nse", nse), ("bse", bse))
            for r in sorted(group, key=lambda r: r["trading_symbol"])]


def listed_now(raw: bytes, underlying: str, exchange: str) -> dict[str, list[str]]:
    """{expiry: contracts} of the index futures and options in today's instrument list."""
    out: dict[str, list[str]] = {}
    for r in _instrument_rows(raw):
        if (r.get("exchange"), r.get("segment"), r.get("underlying_symbol")) == (exchange, "FNO", underlying):
            out.setdefault(r.get("expiry_date") or "", []).append(r["groww_symbol"])
    return out


def expiries(api: GrowwApi, underlying: str, start: date, end: date, market: str | None = None) -> list[str]:
    """Every expiry from `start`. A month that cannot be listed stops the run.

    Groww refuses to list the expiries of a year that has not begun, so those come from today's instrument list.
    """
    exchange, out = _exchange(market or INDICES[underlying][0]), set()
    for year in range(start.year, min(end.year + 1, api.today.year) + 1):
        for month in range(1, 13):
            got = api.get("historical/expiries", {
                "exchange": exchange, "underlying_symbol": underlying, "year": year, "month": month})
            out.update((got or {}).get("expiries") or [])
    out.update(e for e in listed_now(api.instruments(), underlying, exchange) if e[:4] > str(api.today.year))
    return sorted(e for e in out if e >= str(start))


def contracts(lake: Lake, api: GrowwApi, market: str, underlying: str, expiry: str) -> list[str]:
    """Every contract of one expiry. The list of an expired one cannot change, so it is kept.

    For an expiry that has not passed, today's instrument list is added: Groww's contract list left out the live
    futures when tried.
    """
    exchange = _exchange(market)
    live = listed_now(api.instruments(), underlying, exchange).get(expiry, []) if expiry >= str(api.today) else []
    if expiry[:4] > str(api.today.year):
        return live
    key = f"{CONTRACTS}{market}/{underlying}/{expiry}.json"
    saved = lake.store.get(key)
    if saved:
        return json.loads(saved)
    got = api.get("historical/contracts", {
        "exchange": exchange, "underlying_symbol": underlying, "expiry_date": expiry})
    out = (got or {}).get("contracts") or []
    if out and expiry < str(api.today):
        lake.store.put(key, json.dumps(out).encode())
    return out + [c for c in live if c not in out]


def lake_name(symbol: str) -> str:
    return re.sub(r"[^A-Za-z0-9.\-]", "_", symbol)


def newest_first(dates: list[str], today: date) -> list[str]:
    """Expiries newest first, up to the nearest live ones; the far dated ones, with little history, come last."""
    near = str(today + timedelta(days=NEAR_DAYS))
    return sorted((e for e in dates if e <= near), reverse=True) + sorted(e for e in dates if e > near)


def _derivatives(datasets, prefix: str, listed: dict[str, tuple[str, list[str]]], kind: str,
                 today: date) -> list[Job]:
    """Future or option jobs of {underlying: (market, expiries)} when the dataset is asked for."""
    if prefix + kind not in datasets:
        return []
    jobs = []
    for u, (market, dates) in listed.items():
        if kind == "futures":       # weekly expiries have no future; the run finds that out from the contracts
            monthly = {e[:7]: e for e in dates}
            jobs += [Job(kind, market, f"{lake_name(u)}_FUT_{e}", u, "FNO", e) for e in sorted(monthly.values())]
        else:
            jobs += [Job(kind, market, lake_name(u), u, "FNO", e) for e in newest_first(dates, today)]
    return jobs


def plan(datasets, lake: Lake, api: GrowwApi, start: date, end: date, stocks: dict | None = None) -> list[Job]:
    """Jobs in the order they run: the main data first, then everything else Groww has but stock derivatives."""
    def listed(underlyings: dict[str, str], prefix: str):
        if not {prefix + "futures", prefix + "options"} & set(datasets):
            return {}
        return {u: (m, expiries(api, u, start, end, m)) for u, m in underlyings.items()}

    def cash(dataset: str, rows) -> list[Job]:
        names: dict[tuple[str, str], str] = {}
        out = []
        for market, symbol, groww in rows:
            name = lake_name(symbol)
            if names.setdefault((market, name), symbol) != symbol:
                raise GrowwError(f"{symbol} and {names[market, name]} would share the lake name {name}")
            out.append(Job(dataset, market, name, groww, "CASH"))
        return out

    main = listed({u: m for u, (m, _) in INDICES.items()}, "")
    jobs: list[Job] = []
    if "vix" in datasets:       # on its own, ahead of the rest: the forecasts need it before the other indices
        jobs += cash("indices", [x for x in other_indices(api.instruments()) if x[1] == "INDIAVIX"])
    if "indices" in datasets:
        jobs += [Job("indices", m, u, f"{ex}-{u}", "CASH") for u, (m, ex) in INDICES.items()]
    jobs += _derivatives(datasets, "", main, "futures", api.today)
    if "stocks" in datasets:
        if not stocks:
            raise GrowwError("no stocks were given")
        jobs += cash("stocks", [("nse", s, groww) for s, groww in stocks.items()])
    jobs += _derivatives(datasets, "", main, "options", api.today)
    if "other-indices" in datasets:
        taken = {j.key for j in jobs}                # "vix" may have put India VIX there already
        jobs += [j for j in cash("indices", other_indices(api.instruments())) if j.key not in taken]
    others = {}
    if {"other-futures", "other-options"} & set(datasets):
        others = listed(index_underlyings(api.instruments()), "other-")
    jobs += _derivatives(datasets, "other-", others, "futures", api.today)
    jobs += _derivatives(datasets, "other-", others, "options", api.today)
    if "other-stocks" in datasets:      # the ones fetched as "stocks" keep the same key, so they are not fetched twice
        jobs += cash("stocks", other_shares(api.instruments()))
    return jobs


# ---------------------------------------------------------------- candles
def _candle_params(exchange: str, segment: str, symbol: str, a: date, b: date, interval="1minute") -> dict:
    return {"exchange": exchange, "segment": segment, "groww_symbol": symbol, "start_time": f"{a} 00:00:00",
            "end_time": f"{b} 23:59:59", "candle_interval": interval}


def _rows(response: dict | None) -> list:
    got = (response or {}).get("candles") or []
    if any(len(r) < 6 for r in got):
        raise GrowwError("Groww's candles have fewer columns than expected")
    return got


def _table(rows: list) -> tuple[pa.Table, Counter]:
    """Bars from Groww's rows, and how many rows per date had no price."""
    priced, no_price = [], Counter()
    for r in rows:
        if any(x is None for x in r[1:5]):
            no_price[date.fromisoformat(r[0][:10])] += 1
        else:
            priced.append(r)
    columns = list(zip(*priced)) if priced else [()] * 7
    local = pa.array([x[:19].replace("T", " ") for x in columns[0]], pa.string()).cast(pa.timestamp("us"))
    number = lambda v: pa.array([None if x is None else float(x) for x in v], pa.float64())
    oi = number([r[6] if len(r) > 6 else None for r in priced])
    return pa.table({
        "ts": pc.assume_timezone(local, "Asia/Kolkata").cast(pa.timestamp("us", tz="UTC")),
        "session_date": pa.array([date.fromisoformat(x[:10]) for x in columns[0]], pa.date32()),
        "open": number(columns[1]), "high": number(columns[2]), "low": number(columns[3]), "close": number(columns[4]),
        "volume": number([x or 0 for x in columns[5]]),       # an index does not trade: Groww sends null
        "open_interest": oi}), no_price


def _walk(api: GrowwApi, job: Job, symbol: str, start: date, stop: date):
    """(params, response) per window of one futures or option contract, newest first, until two in a row are empty."""
    empty = 0
    for a, b in reversed(_back(start, stop)):
        params = _candle_params(job.exchange, job.segment, symbol, a, b)
        response = api.get("historical/candles", params)
        yield params, response
        empty = 0 if _rows(response) else empty + 1
        if empty >= EMPTY_WINDOWS:
            return


def _back(start: date, stop: date) -> list[tuple[date, date]]:
    """30 day windows that end at `stop` and reach back to `start`, oldest first."""
    out = []
    while stop >= start:
        a = max(start, stop - timedelta(days=WINDOW_DAYS - 1))
        out.insert(0, (a, stop))
        stop = a - timedelta(days=1)
    return out


class RawCopy:
    """Groww's answers as received, compressed as they arrive so a whole expiry never sits in memory."""

    def __init__(self, job: Job, start: date, end: date):
        self.key = f"{RAW}{job.key}/{start}_{end}.jsonl.gz"
        self._buffer = io.BytesIO()
        self._zip = gzip.GzipFile(fileobj=self._buffer, mode="wb", compresslevel=6, mtime=0)
        self._write({"job": asdict(job), "from": str(start), "to": str(end)})

    def _write(self, line: dict) -> None:
        self._zip.write((json.dumps(line, separators=(",", ":")) + "\n").encode())

    def add(self, params: dict, response: dict | None) -> None:
        self._write({"params": params, "response": response})

    def data(self) -> bytes:
        self._zip.close()
        return self._buffer.getvalue()


def _close_minute(job: Job, day: date) -> int:
    """Minutes after midnight IST at which continuous trading ended for this kind of instrument."""
    if job.segment != "FNO" or day < CLOSING_AUCTION:
        return 15 * 60 + 30
    return 15 * 60 + (45 if day >= LATE_DERIVATIVES else 40)


class Clean:
    """Collects the answers of one job, then writes its bars and quality report."""

    def __init__(self, job: Job):
        self.job, self.parts, self.no_price, self.daily_rows = job, [], Counter(), []

    def add(self, params: dict, response: dict | None) -> None:
        rows = _rows(response)
        if params["candle_interval"] == "1day":
            self.daily_rows += rows
            return
        if not rows:
            return
        table, no_price = _table(rows)
        self.no_price += no_price
        if not table.num_rows:
            return
        if self.job.dataset == "options":
            name = params["groww_symbol"]
            strike, right = name.rsplit("-", 2)[-2:]
            n = table.num_rows
            table = table.append_column("strike", pa.array([float(strike)] * n)) \
                         .append_column("right", pa.array([right[0]] * n))
        self.parts.append(table)

    def store(self, lake: Lake, start: date, end: date) -> tuple[int, int, dict, Counter]:
        """(rows, bad bars, flag totals, first bar times)."""
        job = self.job
        if not self.parts:
            return 0, 0, {}, Counter()
        whole = pa.concat_tables(self.parts)
        good = _good(whole)
        bad = whole.num_rows - good.num_rows
        if not good.num_rows:
            raise GrowwError(f"all {bad} bars failed the price checks")
        option = job.dataset == "options"
        unique = _last_of_each(good, ["ts", "strike", "right"] if option else ["ts"])
        repeats = _per_day(good) - _per_day(unique)
        if option:
            self._store_options(lake, unique)
        else:
            lake.write_bars(unique.cast(BARS_SCHEMA), job.market, job.symbol, "1m")

        key = f"quality/{job.key}.json"
        saved = lake.store.get(key)
        report = json.loads(saved) if saved else {"days": {}, "daily_check": False, "last_close": None}
        daily = {date.fromisoformat(r[0][:10]): (float(r[2]), float(r[3]), float(r[5] or 0))
                 for r in self.daily_rows if r[2] is not None and r[3] is not None} or None
        days, last = quality.check(unique, start, end, duplicates=repeats, bad=_per_day(whole) - _per_day(good),
                                   minutes=not option, daily=daily, volume=job.dataset == "stocks",
                                   last_close=report["last_close"], close=lambda d: _close_minute(job, d))
        for day, n in self.no_price.items():
            days.setdefault(str(day), {})["no_price"] = n
        report["days"] = {d: v for d, v in report["days"].items() if not str(start) <= d <= str(end)} | days
        newest = max((x for x in (report["last_close"], last) if x), key=lambda x: x[0], default=None)
        report |= {"daily_check": daily is not None, "last_close": newest,
                   "totals": quality.totals(report["days"])}
        lake.store.put(key, json.dumps(report, sort_keys=True).encode())
        first = unique.group_by("session_date").aggregate([("ts", "min")])["ts_min"].to_pylist()
        return unique.num_rows, bad, quality.totals(days), Counter(x.astimezone(IST).strftime("%H:%M") for x in first)

    def _store_options(self, lake: Lake, rows: pa.Table) -> None:
        job = self.job
        key = f"options/market={job.market}/underlying={job.symbol}/expiry={job.expiry}/data.parquet"
        n = rows.num_rows
        expiry = pa.array([date.fromisoformat(job.expiry)] * n, pa.date32())
        columns = {"expiry": expiry, "iv": pa.nulls(n, pa.float64()), "underlying_price": pa.nulls(n, pa.float64())}
        table = pa.table({f.name: (columns[f.name] if f.name in columns else rows[f.name]).cast(f.type)
                          for f in OPTIONS_SCHEMA}, schema=OPTIONS_SCHEMA)
        old = lake.store.get(key)
        if old is not None:             # a live expiry grows run by run
            table = pa.concat_tables([pq.read_table(pa.BufferReader(old), schema=OPTIONS_SCHEMA), table])
            table = table.set_column(3, "right", table["right"].cast(pa.string()))
            table = _last_of_each(table, ["ts", "strike", "right"])
            table = table.cast(OPTIONS_SCHEMA)
        else:
            table = table.sort_by([("ts", "ascending"), ("strike", "ascending")])
        lake.store.put(key, _parquet_bytes(table))


# ---------------------------------------------------------------- running
class GrowwRunner(Runner):
    ledger_key = LEDGER_KEY
    size_check_every = 900                  # seconds: a run is long enough to fill the bucket on its own
    _sized = None

    def _guard(self, job: Job) -> None:
        now = time.monotonic()
        with self._lock:
            due = self._sized is not None and now - self._sized >= self.size_check_every
            if due or self._sized is None:
                self._sized = now
        if due:
            used = sum(s for _, s in self.lake.store.list(""))
            if used > self.max_bytes:
                if not self._stop.is_set():
                    self.log(f"stopping: {used / 1e9:.1f} GB stored, the limit is {self.max_bytes / 1e9:.0f} GB")
                self._stop.set()
        super()._guard(job)

    def report(self) -> dict:
        return {**super().report(), "rate_limited": self.api.rate_limited}

    def _one(self, job: Job) -> tuple[str, str]:
        start = self.start
        end = min(self.end, date.fromisoformat(job.expiry)) if job.expiry else self.end
        if end < start:
            return "skipped", ""
        with self._lock:
            old = self.ledger.get(job.key)
        if old and self.retry_empty and old["status"] == "empty":
            old = None
        if old and old["from"] <= str(start):
            if old["to"] >= str(end):
                return "skipped", ""
            start = date.fromisoformat(old["to"]) + timedelta(days=1)
        else:
            old = None

        raw, clean = RawCopy(job, start, end), Clean(job)
        got = False
        try:
            for params, response in self._fetch(job, start, end):
                raw.add(params, response)
                clean.add(params, response)
                got = got or bool(_rows(response))
        finally:
            data = raw.data()
        if got:
            self.lake.store.put(raw.key, data)              # first, so nothing paid for is lost
        rows, bad, flags, opens = clean.store(self.lake, start, end)
        prev = old or {"from": str(start), "rows": 0, "bad_bars": 0, "status": "empty"}
        entry = {"from": prev["from"], "to": str(end), "rows": prev["rows"] + rows, "bad_bars": prev["bad_bars"] + bad,
                 "status": "done" if rows else prev["status"]}
        with self._lock:
            self.ledger[job.key] = entry
            self.rep["rows"] += rows
            self.rep["bad_bars"] += bad
            self.flags.update(flags)
            if rows:
                self.opens[job.dataset] += opens
        return entry["status"], f"{rows:,} rows" + (f", {bad} bad bars left out" if bad else "")

    def _fetch(self, job: Job, start: date, end: date):
        """(params, response) of every candle call of the job."""
        if job.dataset in ("indices", "stocks"):
            got = False
            for a, b in windows(start, end, WINDOW_DAYS):
                params = _candle_params(job.exchange, job.segment, job.groww, a, b)
                response = self.api.get("historical/candles", params)
                got = got or bool(_rows(response))
                yield params, response
            if got:                     # daily bars to check the minute bars against; a refusal skips the check
                for a, b in windows(start, end, DAILY_DAYS):
                    params = _candle_params(job.exchange, job.segment, job.groww, a, b, "1day")
                    try:
                        response = self.api.get("historical/candles", params)
                    except (OutOfBudget, DhanAuthError):
                        raise
                    except GrowwError:
                        response = None
                    yield params, response
            return
        listed = contracts(self.lake, self.api, job.market, job.groww, job.expiry)
        suffix = ("FUT",) if job.dataset == "futures" else ("CE", "PE")
        for symbol in self._pick([c for c in listed if c.endswith(suffix)]):
            yield from _walk(self.api, job, symbol, start, end)

    def _pick(self, symbols: list[str]) -> list[str]:
        return symbols


class _SampleRunner(GrowwRunner):
    def _pick(self, symbols: list[str]) -> list[str]:
        if len(symbols) <= 6:
            return symbols
        ordered = sorted(symbols, key=lambda s: (float(s.rsplit("-", 2)[-2]), s))
        middle = len(ordered) // 2
        return ordered[middle - 3:middle + 3]


def rebuild(lake: Lake, log=print, workers: int = 4) -> dict:
    """Remake clean bars and quality reports from the raw copies. Groww is not called."""
    keys = sorted(k for k, _ in lake.store.list(RAW) if k.endswith(".jsonl.gz"))
    rep = {"files": len(keys), "rows": 0, "failed": 0, "failures": []}
    jobs: dict[str, list[str]] = {}
    for key in keys:                        # one job's files stay in date order; jobs run side by side
        jobs.setdefault(key.rsplit("/", 1)[0], []).append(key)
    lock, seen = threading.Lock(), Counter()

    def one_job(files: list[str]) -> None:
        for key in files:
            try:
                with gzip.GzipFile(fileobj=io.BytesIO(lake.store.get(key))) as f:
                    head = json.loads(f.readline())
                    clean = Clean(Job(**head["job"]))
                    for line in f:
                        x = json.loads(line)
                        clean.add(x["params"], x["response"])
                rows = clean.store(lake, date.fromisoformat(head["from"]), date.fromisoformat(head["to"]))[0]
                line = f"{rows:,} rows"
            except Exception as e:          # one bad file must not lose the others
                rows, line = None, f"{type(e).__name__}: {e}"
            with lock:
                seen["files"] += 1
                if rows is None:
                    rep["failed"] += 1
                    rep["failures"].append(f"{key}: {line}")
                else:
                    rep["rows"] += rows
                log(f"[{seen['files']}/{len(keys)}] {key}: {line}")

    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(one_job, jobs.values()))
    lake.build_catalog()
    return rep


# ---------------------------------------------------------------- which stocks
def universe(lake: Lake, api: GrowwApi, shares: dict[str, str], start: date, end: date, top: int = TOP_STOCKS,
             workers: int = 8, log=print) -> dict:
    """Every stock that was among the `top` by traded value in any calendar year of start..end.

    Traded value is close x volume added over the days of the year, from Groww's daily bars. The choice is saved the
    first time and reused, so later runs keep the same stocks. Companies that Groww no longer lists cannot be ranked.
    """
    saved = lake.store.get(UNIVERSE_KEY)
    if saved:
        return json.loads(saved)
    years = [(max(start, date(y, 1, 1)), min(end, date(y, 12, 31))) for y in range(start.year, end.year + 1)]
    log(f"ranking {len(shares)} stocks by traded value")

    def value(item):
        symbol, groww = item
        out = [0.0] * len(years)
        try:
            for a, b in windows(start, end, DAILY_DAYS):
                got = api.get("historical/candles", _candle_params("NSE", "CASH", groww, a, b, "1day"))
                for r in _rows(got):
                    day = date.fromisoformat(r[0][:10])
                    for i, (first, last) in enumerate(years):
                        if first <= day <= last:
                            out[i] += float(r[4] or 0) * float(r[5] or 0)
        except (OutOfBudget, DhanAuthError):
            raise
        except GrowwError:
            return symbol, None
        return symbol, out

    with ThreadPoolExecutor(workers) as pool:
        got = dict(pool.map(value, sorted(shares.items())))
    bad = sorted(s for s, v in got.items() if v is None)
    if len(bad) > len(shares) * 0.02:
        raise GrowwError(f"{len(bad)} of {len(shares)} stocks could not be ranked, so no list was saved. Run again")
    out = {"rule": f"top {top} by close x volume in each calendar year", "unranked": bad, "years": []}
    for i, (a, b) in enumerate(years):
        ranked = sorted((s for s, v in got.items() if v and v[i] > 0), key=lambda s: (-got[s][i], s))[:top]
        out["years"].append({"from": str(a), "to": str(b), "symbols": ranked})
    out["symbols"] = sorted({s for y in out["years"] for s in y["symbols"]})
    lake.store.put(UNIVERSE_KEY, json.dumps(out).encode())
    return out


def chosen_stocks(universe: dict, shares: dict[str, str], latest_top: int | None = None) -> dict[str, str]:
    """{symbol: Groww symbol} to download: every chosen stock A to Z, or only the latest year's most traded
    `latest_top`, most traded first."""
    symbols = universe["years"][-1]["symbols"][:latest_top] if latest_top else universe["symbols"]
    return {s: shares[s] for s in symbols if s in shares}


# ---------------------------------------------------------------- what is saved
def coverage(lake: Lake, start: date = START) -> dict:
    """Which of the chosen stocks are saved, how far back each goes, and which of the most traded are not saved.

    A stock is saved once the download recorded it. "Most traded" is the order inside each year of the saved
    choice. Also rebuilds the catalog, which a run stopped half way did not.
    """
    chosen = lake.store.get(UNIVERSE_KEY)
    if not chosen:
        raise GrowwError("no stock list has been saved yet")
    u = json.loads(chosen)
    ledger = json.loads(lake.store.get(LEDGER_KEY) or b"{}")
    lake.build_catalog()
    spans: dict[str, list] = {}
    for key, part in json.loads(lake.store.get("catalog/stats.json")).items():
        found = re.match(r"bars/market=nse/symbol=([^/]+)/timeframe=1m/", key)
        if found and part["rows"]:
            first, last = spans.get(found[1], (part["first"], part["last"]))
            spans[found[1]] = [min(first, part["first"]), max(last, part["last"])]
    names = {s: lake_name(s) for s in u["symbols"]}
    saved = {s for s, n in names.items() if ledger.get(f"stocks/nse/{n}", {}).get("status") == "done" and n in spans}
    newest = max((spans[names[s]][1][:10] for s in saved), default=str(start))
    early, recent = str(start + timedelta(days=10)), str(date.fromisoformat(newest) - timedelta(days=10))
    from_start = sorted(s for s in saved if spans[names[s]][0][:10] <= early)
    latest = u["years"][-1]["symbols"]
    by_year = {}
    for year in u["years"]:
        ranked = year["symbols"]
        by_year[year["from"][:4]] = {
            "listed": len(ranked), "saved": sum(s in saved for s in ranked),
            "saved_of_top_100": sum(s in saved for s in ranked[:100]),
            "saved_of_top_500": sum(s in saved for s in ranked[:500]),
            "top_missing": [s for s in ranked if s not in saved][:25]}
    dropped = set(u["symbols"]) - set(latest)
    missing = [s for s in latest if s not in saved]
    missing += sorted(set(u["symbols"]) - saved - set(latest))
    return {"chosen": len(u["symbols"]), "saved": len(saved),
            "half_saved": sorted(s for s, n in names.items() if n in spans and s not in saved),
            "from_the_start": len(from_start), "started_later": len(saved) - len(from_start),
            "stopped_trading": sum(spans[names[s]][1][:10] < recent for s in saved), "newest_bar": newest,
            "by_year": by_year,
            "dropped_from_latest_year": {"total": len(dropped), "saved": len(dropped & saved)},
            "missing_by_latest_rank": missing}


# ---------------------------------------------------------------- command line
def sample(api: GrowwApi, shares: dict[str, str], end: date, stock: str = "RELIANCE", log=print) -> dict:
    """10 recent days and 10 days of January 2020, six option strikes per expiry, into a temp folder."""
    out = {}
    for name, a, b in (("recent", end - timedelta(days=9), end), ("2020", date(2020, 1, 20), date(2020, 1, 29))):
        with tempfile.TemporaryDirectory() as tmp:
            lake = Lake(tmp)
            jobs = plan(["indices", "stocks"], lake, api, a, b, {stock: shares[stock]})
            for u, (market, _) in INDICES.items():
                dates = [e for e in expiries(api, u, a, b) if e <= str(b + timedelta(days=40))]
                if dates:
                    nearest = dates[0]
                    monthly = [e for e in dates if e[:7] == nearest[:7]][-1]
                    jobs.append(Job("options", market, u, u, "FNO", nearest))
                    jobs.append(Job("futures", market, f"{u}_FUT_{monthly}", u, "FNO", monthly))
            r = _SampleRunner(lake, api, a, b, workers=6, log=log)
            out[name] = {"from": str(a), "to": str(b), **r.run(jobs)}
            out[name]["bytes"] = sum(s for _, s in lake.store.list(""))
    return out


def estimate(lake: Lake, api: GrowwApi, jobs: list[Job], start: date, end: date) -> dict:
    """Rough calls per dataset. Options assume 4 calls a contract: two with rows and two empty."""
    calls = Counter()
    for j in jobs:
        if j.dataset in ("indices", "stocks"):
            calls[j.dataset] += len(windows(start, end, WINDOW_DAYS)) + len(windows(start, end, DAILY_DAYS))
        elif j.dataset == "futures":
            calls[j.dataset] += 6
        else:
            listed = contracts(lake, api, j.market, j.groww, j.expiry)
            calls[j.dataset] += 4 * sum(c.endswith(("CE", "PE")) for c in listed)
    return dict(calls)


def main(argv: list[str] | None = None) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="python -m engine.groww_history", description="Groww minute history to the lake")
    ap.add_argument("cmd", choices=("check-storage", "plan", "sample", "download", "rebuild", "coverage"))
    ap.add_argument("--datasets", default="all", help="all, or some of " + ",".join(DATASETS))
    ap.add_argument("--start", type=date.fromisoformat, default=START)
    ap.add_argument("--end", type=date.fromisoformat, help="default: yesterday in India")
    ap.add_argument("--stocks-file", help="NSE symbols, one per line, in place of the 1,000 most traded in each year")
    ap.add_argument("--latest-top", type=int,
                    help="stocks only: just the latest year's this many most traded, most traded first")
    ap.add_argument("--max-minutes", type=float, default=330)
    ap.add_argument("--retry-empty", action="store_true", help="ask again where Groww had no data before")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "check-storage":
            print(json.dumps(check_storage(Lake.from_env()), indent=2))
            return 0
        if a.cmd == "rebuild":
            out = rebuild(Lake.from_env())
            print(json.dumps(out, indent=2))
            return 1 if out["failed"] else 0
        if a.cmd == "coverage":
            print(json.dumps(coverage(Lake.from_env(), a.start), indent=1))
            return 0
        end = a.end or datetime.now(IST).date() - timedelta(days=1)
        if a.start > end:
            raise GrowwError("the start date is after the end date")
        sets = DATASETS if a.datasets == "all" else tuple(x.strip() for x in a.datasets.split(","))
        if set(sets) - set(DATASETS) - {"vix"}:
            raise GrowwError(f"datasets must be all or some of {', '.join(DATASETS)}")
        api = GrowwApi.from_env(max_minutes=a.max_minutes)
        if a.cmd == "sample":
            out = sample(api, parse_instruments(api.instruments()), end)
            print(json.dumps(out, indent=2))
            return 1 if any(x["failed"] or x["unfinished"] for x in out.values()) else 0
        lake = Lake.from_env()
        stocks: dict[str, str] = {}
        if "stocks" in sets:
            shares = parse_instruments(api.instruments())
            if a.stocks_file:
                with open(a.stocks_file, encoding="utf-8") as f:
                    wanted = [s for s in (line.split("#")[0].strip().upper() for line in f) if s]
                missing = [s for s in wanted if s not in shares]
                if missing:
                    raise GrowwError(f"not in Groww's list of NSE shares: {', '.join(missing[:20])}")
                stocks = {s: shares[s] for s in wanted}
            elif a.cmd == "download":
                u = universe(lake, api, shares, a.start, end)
                gone = [s for s in u["symbols"] if s not in shares]
                stocks = chosen_stocks(u, shares, a.latest_top)
                print(f"{len(stocks)} stocks chosen; {len(u['unranked'])} could not be ranked: {u['unranked']}")
                if gone:
                    print(f"warning: no longer in Groww's list, so not updated: {', '.join(gone)}")
            else:
                print(f"{len(shares)} stocks can be ranked. The choice is made when the download starts, "
                      "so stocks are not counted here.")
                sets = tuple(x for x in sets if x != "stocks")
        jobs = plan(sets, lake, api, a.start, end, stocks)
        if a.cmd == "plan":
            calls = estimate(lake, api, jobs, a.start, end)
            print(json.dumps({"from": str(a.start), "to": str(end), "jobs": len(jobs), "estimated_calls": calls,
                              "estimated_hours": round(sum(calls.values()) / PER_SECOND / 3600, 1)}, indent=2))
            return 0
        rep = GrowwRunner(lake, api, a.start, end, workers=6, retry_empty=a.retry_empty).run(jobs)
        print(json.dumps(rep, indent=2))
        if rep["unfinished"]:
            print(f"{rep['unfinished']} jobs are left. Run the download again to continue.")
        return 1 if rep["failed"] else 0
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
