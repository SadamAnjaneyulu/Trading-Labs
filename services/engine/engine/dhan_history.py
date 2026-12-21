"""Download Dhan's minute history into the lake, resumably.

  python -m engine.dhan_history check-storage             write, read and delete one small file in the bucket
  python -m engine.dhan_history plan --datasets all       count the jobs and API calls, download nothing
  python -m engine.dhan_history sample                    a few days now and 5 years ago into a temp folder, with a report
  python -m engine.dhan_history download --datasets all   the real download; run it again to continue or to update
  python -m engine.dhan_history rebuild                   remake bars and quality reports from the raw copies

Needs DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN (the token lasts 24 hours) and the lake settings from store.py.

What Dhan offers (docs read 2026-12-21, not yet tested with a live account):
  /charts/intraday       1 minute bars, 5 years, 90 days per call, active instruments only. So stocks and index
                         values have 5 years, while futures exist only for contracts that have not expired.
  /charts/rollingoption  expired options, 5 years, 30 days per call, toDate not inclusive. A series is "ATM+2", not a
                         contract: its strike moves with the index. ATM+-10 near expiry, ATM+-3 otherwise.
The option response holds the strike but not the expiry date, so rows keep expiry_flag and expiry_code as asked for
and no expiry date is made up. They live apart from the options dataset in lake.py, which needs a real expiry.

  options_rolling/market=<m>/underlying=<u>/expiry=<week1|week2|month1|month2>/window=<yyyy-mm-dd>/data.parquet

Three layers in the bucket:
  raw/dhan/<job>/<from>_<to>.jsonl.gz   Dhan's answers as received; `rebuild` remakes the rest from these, without Dhan
  bars/..., options_rolling/...         clean bars
  quality/<job>.json                    what looks wrong, per session date (see quality.py)

dhan/ledger.json records what each job covers. A job is recorded only after all of its calls worked and its rows are
stored, so an interrupted run never leaves a hidden gap. Run one download at a time: the ledger has one writer.
"""
from __future__ import annotations

import csv
import gzip
import io
import json
import os
import re
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.compute as pc

from . import quality
from .lake import BARS_SCHEMA, Lake, _parquet_bytes

API = "https://api.dhan.co/v2"
MASTER_URL = "https://images.dhan.co/api-data/api-scrip-master.csv"
LEDGER_KEY = "dhan/ledger.json"
UNIVERSE_KEY = "dhan/universe.json"
RAW = "raw/dhan/"
TOP_STOCKS = 1000
IST = timezone(timedelta(hours=5, minutes=30))
DATASETS = ("indices", "futures", "stocks", "options")
INTRADAY_DAYS, OPTION_DAYS = 90, 30
OPTION_ANCHOR = date(2020, 1, 1)            # option windows start here, so they stay the same from run to run
INDICES = {"NIFTY": ("nse", "13", "NSE_FNO"), "BANKNIFTY": ("nse", "25", "NSE_FNO"), "SENSEX": ("bse", "51", "BSE_FNO")}
OPTION_SERIES = (("WEEK", 1, 10), ("WEEK", 2, 3), ("MONTH", 1, 10), ("MONTH", 2, 3))   # flag, code, strikes each side
MAX_BYTES = 90_000_000_000                  # stop short of Hugging Face's 100 GB free private storage
MAX_CALLS = 95_000                          # Dhan allows 100,000 data calls a day

RETRY = {"DH-904", "DH-908", "DH-909", "800", "805"}
STOP = {"DH-901", "DH-902", "DH-903", "806", "807", "808", "809", "810"}
NO_DATA = "DH-907"

ROLLING_SCHEMA = pa.schema([
    pa.field("ts", pa.timestamp("us", tz="UTC"), nullable=False),
    pa.field("session_date", pa.date32(), nullable=False),
    pa.field("expiry_flag", pa.string(), nullable=False),       # WEEK or MONTH
    pa.field("expiry_code", pa.int8(), nullable=False),         # 1 near, 2 next
    pa.field("offset", pa.int8(), nullable=False),              # strikes from ATM: 0 is ATM, 2 is ATM+2
    pa.field("right", pa.string(), nullable=False),             # C or P
    pa.field("strike", pa.float64(), nullable=False),
    pa.field("open", pa.float64(), nullable=False),
    pa.field("high", pa.float64(), nullable=False),
    pa.field("low", pa.float64(), nullable=False),
    pa.field("close", pa.float64(), nullable=False),
    pa.field("volume", pa.float64(), nullable=False),
    pa.field("open_interest", pa.float64(), nullable=True),
    pa.field("iv", pa.float64(), nullable=True),
    pa.field("underlying_price", pa.float64(), nullable=True),
])


class DhanError(RuntimeError):
    pass


class DhanAuthError(DhanError):
    """The token or subscription does not work, so no later call can work either."""


class OutOfBudget(DhanError):
    """The call or time budget is used up. What is stored stays, and the next run continues."""


# ---------------------------------------------------------------- API
def _send(method: str, url: str, headers: dict, body: dict | None) -> tuple[int, bytes]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class DhanApi:
    """Rate limited calls shared by all workers. `send` is replaced in tests."""

    def __init__(self, client_id: str, token: str, send=_send, per_second: float = 4.0, max_calls: int = MAX_CALLS,
                 max_minutes: float | None = None, sleep=time.sleep):
        self._headers = {"access-token": token, "client-id": client_id, "Content-Type": "application/json",
                         "Accept": "application/json"}
        self._send, self._sleep, self._gap = send, sleep, 1.0 / per_second
        self._max_calls, self._lock, self._next = max_calls, threading.Lock(), 0.0
        self._deadline = time.monotonic() + max_minutes * 60 if max_minutes else None
        self.calls = 0

    @classmethod
    def from_env(cls, **kw) -> "DhanApi":
        cid, tok = (os.environ.get(k, "").strip() for k in ("DHAN_CLIENT_ID", "DHAN_ACCESS_TOKEN"))
        if not cid or not tok:
            raise DhanAuthError("set DHAN_CLIENT_ID and DHAN_ACCESS_TOKEN")
        return cls(cid, tok, **kw)

    def master(self) -> bytes:
        status, raw = self._send("GET", MASTER_URL, {}, None)
        if status != 200:
            raise DhanError(f"Dhan's instrument list could not be downloaded (HTTP {status})")
        return raw

    def _turn(self) -> None:
        with self._lock:
            now = time.monotonic()
            if self.calls >= self._max_calls:
                raise OutOfBudget("the call limit for this run is used up")
            if self._deadline and now >= self._deadline:
                raise OutOfBudget("the time limit for this run is used up")
            self.calls += 1
            at = max(now, self._next)
            self._next = at + self._gap
        if at > now:
            self._sleep(at - now)

    def post(self, path: str, body: dict) -> dict | None:
        """The parsed answer, or None when Dhan says there is no data."""
        why = ""
        for attempt in range(6):
            if attempt:
                self._sleep(min(60, 2 ** attempt))
            self._turn()
            try:
                status, raw = self._send("POST", f"{API}/{path}", self._headers, body)
            except OSError as e:            # timeouts, resets and DNS failures
                why = type(e).__name__
                continue
            try:
                out = json.loads(raw)
            except ValueError:
                out = None
            code = str(out.get("errorCode") or "") if isinstance(out, dict) else ""
            if code in STOP or status in (401, 403):
                raise DhanAuthError(f"Dhan refused the login or the Data API plan ({code or status}). Put a new "
                                    "DHAN_ACCESS_TOKEN in place, check that the Data API plan is active, and run again")
            if code == NO_DATA:
                return None
            if status == 429 or status >= 500 or code in RETRY or (status == 200 and out is None):
                why = code or f"HTTP {status}"
                continue
            if status != 200 or code or not isinstance(out, dict):
                raise DhanError(f"Dhan refused the request ({code or f'HTTP {status}'})")
            return out
        raise DhanError(f"Dhan did not answer after 6 tries ({why})")


# ---------------------------------------------------------------- planning
@dataclass(frozen=True)
class Job:
    dataset: str
    market: str
    symbol: str             # name in the lake
    security_id: str
    segment: str
    instrument: str
    expiry_flag: str = ""   # the rest is for options only
    expiry_code: int = 0
    width: int = 0
    window: tuple[date, date] | None = None

    @property
    def key(self) -> str:
        base = f"{self.dataset}/{self.market}/{self.symbol}"
        return f"{base}/{self.series}/{self.window[0]}" if self.window else base

    @property
    def series(self) -> str:
        return f"{self.expiry_flag.lower()}{self.expiry_code}"

    def span(self, start: date, end: date) -> tuple[date, date]:
        return (max(start, self.window[0]), min(end, self.window[1])) if self.window else (start, end)


def windows(start: date, end: date, days: int) -> list[tuple[date, date]]:
    """Back to back windows of at most `days` calendar days, both ends inclusive."""
    out = []
    while start <= end:
        stop = min(end, start + timedelta(days=days - 1))
        out.append((start, stop))
        start = stop + timedelta(days=1)
    return out


def parse_master(raw: bytes) -> dict:
    """Security ids by kind. Ids repeat across segments, so exchange, segment and type must all match."""
    out: dict = {"stocks": {}, "shares": set(), "indices": set(), "futures": []}
    for r in csv.DictReader(io.StringIO(raw.decode("utf-8-sig", "replace"))):
        try:
            exch, seg, sid, kind, sym = (r[k].strip() for k in (
                "SEM_EXM_EXCH_ID", "SEM_SEGMENT", "SEM_SMST_SECURITY_ID", "SEM_INSTRUMENT_NAME", "SEM_TRADING_SYMBOL"))
            series, expiry, sub = r["SEM_SERIES"], r["SEM_EXPIRY_DATE"], r["SEM_EXCH_INSTRUMENT_TYPE"]
        except (KeyError, AttributeError) as e:
            raise DhanError(f"Dhan's instrument list has changed its columns ({e})") from e
        if (exch, seg, kind) == ("NSE", "E", "EQUITY") and (series or "").strip() == "EQ":
            if out["stocks"].setdefault(sym, sid) != sid:
                raise DhanError(f"Dhan lists {sym} twice in the EQ series")
            if (sub or "").strip() == "ES":         # equity shares; funds such as NIFTYBEES carry another type
                out["shares"].add(sym)
        elif seg == "I" and kind == "INDEX":
            out["indices"].add((exch, sid))
        elif seg == "D" and kind == "FUTIDX" and sym.split("-")[0] in INDICES:
            out["futures"].append((sym.split("-")[0], date.fromisoformat(expiry[:10]), sid))
    return out


def plan(datasets, master: dict, start: date, end: date, stocks=()) -> list[Job]:
    jobs: list[Job] = []
    if "indices" in datasets:
        for sym, (mkt, sid, _) in INDICES.items():
            if (mkt.upper(), sid) not in master["indices"]:
                raise DhanError(f"{sym} no longer has the id {sid} in Dhan's instrument list")
            jobs.append(Job("indices", mkt, sym, sid, "IDX_I", "INDEX"))
    if "futures" in datasets:
        for sym, exp, sid in sorted(master["futures"]):
            mkt, _, seg = INDICES[sym]
            jobs.append(Job("futures", mkt, f"{sym}_FUT_{exp}", sid, seg, "FUTIDX"))
    if "stocks" in datasets:
        if not stocks:
            raise DhanError("no stocks were given")
        missing = [s for s in stocks if s not in master["stocks"]]
        if missing:
            raise DhanError(f"{len(missing)} stocks are not in Dhan's NSE EQ list: {', '.join(missing[:20])}")
        names: dict[str, str] = {}
        for s in dict.fromkeys(stocks):
            name = re.sub(r"[^A-Za-z0-9.\-]", "_", s)
            if names.setdefault(name, s) != s:
                raise DhanError(f"{s} and {names[name]} would share the lake name {name}")
            jobs.append(Job("stocks", "nse", name, master["stocks"][s], "NSE_EQ", "EQUITY"))
    if "options" in datasets:
        for w in windows(OPTION_ANCHOR, end + timedelta(days=OPTION_DAYS), OPTION_DAYS):
            if w[1] < start or w[0] > end:
                continue
            for sym, (mkt, sid, seg) in INDICES.items():
                jobs += [Job("options", mkt, sym, sid, seg, "OPTIDX", f, c, n, w) for f, c, n in OPTION_SERIES]
    return jobs


def requests_for(job: Job, start: date, end: date) -> list[tuple[str, dict, dict]]:
    """(path, body, tags) of every call the job needs for start..end inclusive."""
    if job.dataset != "options":
        return [("charts/intraday", {
            "securityId": job.security_id, "exchangeSegment": job.segment, "instrument": job.instrument,
            "interval": "1", "oi": job.dataset == "futures",
            "fromDate": f"{a} 00:00:00", "toDate": f"{b} 23:59:00"}, {})
            for a, b in windows(start, end, INTRADAY_DAYS)]
    out = []
    for off in range(-job.width, job.width + 1):
        for side, right in (("CALL", "C"), ("PUT", "P")):
            out.append(("charts/rollingoption", {
                "exchangeSegment": job.segment, "interval": "1", "securityId": int(job.security_id),
                "instrument": job.instrument, "expiryFlag": job.expiry_flag, "expiryCode": job.expiry_code,
                "strike": f"ATM{off:+d}" if off else "ATM", "drvOptionType": side,
                "requiredData": ["open", "high", "low", "close", "iv", "volume", "strike", "oi", "spot"],
                "fromDate": str(start), "toDate": str(end + timedelta(days=1))}, {"offset": off, "right": right}))
    return out


# ---------------------------------------------------------------- parsing
def _columns(raw: dict, need, optional=()) -> dict:
    n = len(raw.get("timestamp") or [])
    out = {}
    for c in ("timestamp", *need, *optional):
        v = raw.get(c)
        if not v and c in optional:
            v = [None] * n
        if v is None or len(v) != n:
            raise DhanError(f"Dhan's answer has {len(v or [])} values of {c} for {n} timestamps")
        out[c] = v
    return out


def _times(stamps) -> tuple[pa.Array, pa.Array]:
    sec = pa.array([int(x) for x in stamps], pa.int64())
    local = pc.add(sec, int(IST.utcoffset(None).total_seconds()))
    return (pc.multiply(sec, 1_000_000).cast(pa.timestamp("us", tz="UTC")),
            pc.floor(pc.divide(local.cast(pa.float64()), 86400.0)).cast(pa.int32()).cast(pa.date32()))


def _floats(v) -> pa.Array:
    return pa.array([None if x is None else float(x) for x in v], pa.float64())


def _good(t: pa.Table) -> pa.Table:
    """Only bars whose prices are finite, positive and consistent, with no negative volume. Never repaired."""
    o, h, l, c, v = (t[x] for x in ("open", "high", "low", "close", "volume"))
    ok = pc.and_(pc.greater_equal(h, pc.max_element_wise(o, c)), pc.less_equal(l, pc.min_element_wise(o, c)))
    for cond in (pc.greater(l, 0), pc.is_finite(o), pc.is_finite(h), pc.is_finite(l), pc.is_finite(c),
                 pc.greater_equal(v, 0)):
        ok = pc.and_(ok, cond)
    for x in (o, h, l, c, v):
        ok = pc.and_(ok, pc.is_valid(x))
    return t.filter(pc.fill_null(ok, False))


def _bars(raw: dict, job: Job) -> pa.Table:
    need, optional = ["open", "high", "low", "close", "volume"], ["open_interest"]
    index_without_volume = job.dataset == "indices" and not raw.get("volume")
    if index_without_volume:
        need.remove("volume")               # an index does not trade, so it has no volume of its own
    c = _columns(raw, need, optional)
    if index_without_volume:
        c["volume"] = [0.0] * len(c["timestamp"])
    ts, day = _times(c["timestamp"])
    return pa.table({"ts": ts, "session_date": day, **{k: _floats(c[k]) for k in
                    ("open", "high", "low", "close", "volume", "open_interest")}})


def _option_rows(raw: dict, job: Job, tags: dict) -> pa.Table | None:
    data = raw.get("data")
    if not isinstance(data, dict):
        raise DhanError("Dhan's option answer has no data field")
    side = data.get("ce" if tags["right"] == "C" else "pe")
    if not side or not side.get("timestamp"):
        return None
    c = _columns(side, ["open", "high", "low", "close", "volume", "strike"], ["oi", "iv", "spot"])
    ts, day = _times(c["timestamp"])
    n = len(ts)
    return pa.table({
        "ts": ts, "session_date": day, "expiry_flag": pa.array([job.expiry_flag] * n),
        "expiry_code": pa.array([job.expiry_code] * n, pa.int8()), "offset": pa.array([tags["offset"]] * n, pa.int8()),
        "right": pa.array([tags["right"]] * n), "strike": _floats(c["strike"]),
        **{k: _floats(c[k]) for k in ("open", "high", "low", "close", "volume")},
        "open_interest": _floats(c["oi"]), "iv": _floats(c["iv"]), "underlying_price": _floats(c["spot"])})


def rolling_key(job: Job) -> str:
    return (f"options_rolling/market={job.market}/underlying={job.symbol}/expiry={job.series}/"
            f"window={job.window[0]}/data.parquet")


def raw_copy(job: Job, start: date, end: date, records: list[dict]) -> tuple[str, bytes]:
    head = {"job": {**asdict(job), "window": [str(d) for d in job.window] if job.window else None},
            "from": str(start), "to": str(end)}
    text = "\n".join(json.dumps(x, separators=(",", ":")) for x in [head, *records])
    return f"{RAW}{job.key}/{start}_{end}.jsonl.gz", gzip.compress(text.encode(), 6, mtime=0)


def _daily(records: list[dict], job: Job) -> dict | None:
    """{date: (high, low, volume)} from the daily answer, or None when there is none to compare with."""
    raw = next((x["response"] for x in records if x["path"] == "charts/historical"), None)
    if not raw:
        return None
    need = ["high", "low"] + (["volume"] if job.dataset == "stocks" else [])
    c = _columns(raw, need)
    volume = c.get("volume") or [0] * len(c["timestamp"])
    return {d: (float(h), float(l), float(v)) for d, h, l, v in
            zip(_times(c["timestamp"])[1].to_pylist(), c["high"], c["low"], volume)}


def _per_day(table: pa.Table) -> Counter:
    return Counter(table["session_date"].to_pylist())


def _last_of_each(table: pa.Table, keys: list[str]) -> pa.Table:
    """One row per key, the last one sent, sorted by key."""
    idx = table.append_column("__i", pa.array(range(table.num_rows), pa.int64()))
    keep = idx.group_by(keys).aggregate([("__i", "max")])["__i_max"]
    return table.take(keep).sort_by([(k, "ascending") for k in keys])


def ingest(lake: Lake, job: Job, start: date, end: date, records: list[dict]) -> tuple[int, int, dict, Counter]:
    """Clean bars and the quality report from Dhan's answers: (rows, bad bars, flag totals, session opens)."""
    parts = []
    for x in records:
        if x["response"] is None or x["path"] == "charts/historical":
            continue
        t = _option_rows(x["response"], job, x["tags"]) if job.window else _bars(x["response"], job)
        if t is not None and t.num_rows:
            parts.append(t)
    if not parts:
        return 0, 0, {}, Counter()
    whole = pa.concat_tables(parts)
    good = _good(whole)
    bad = whole.num_rows - good.num_rows
    if not good.num_rows:
        raise DhanError(f"all {bad} bars failed the price checks")
    keys = ["ts", "offset", "right"] if job.window else ["ts"]
    unique = _last_of_each(good, keys)
    repeats = _per_day(good) - _per_day(unique)
    if job.window:
        lake.store.put(rolling_key(job), _parquet_bytes(unique.select(ROLLING_SCHEMA.names).cast(ROLLING_SCHEMA)))
    else:
        lake.write_bars(unique.cast(BARS_SCHEMA), job.market, job.symbol, "1m")

    key = f"quality/{job.key}.json"
    saved = lake.store.get(key)
    report = json.loads(saved) if saved else {"days": {}, "daily_check": False, "last_close": None}
    daily = None
    try:
        daily = _daily(records, job)
    except (DhanError, TypeError, ValueError):
        pass                                # the check is skipped and the report says so
    days, last = quality.check(unique, start, end, duplicates=repeats, bad=_per_day(whole) - _per_day(good),
                               minutes=not job.window, daily=daily, volume=job.dataset == "stocks",
                               last_close=report["last_close"])
    report["days"] = {d: v for d, v in report["days"].items() if not str(start) <= d <= str(end)} | days
    newest = max((x for x in (report["last_close"], last) if x), key=lambda x: x[0], default=None)
    report |= {"daily_check": daily is not None, "last_close": newest, "totals": quality.totals(report["days"])}
    lake.store.put(key, json.dumps(report, sort_keys=True).encode())

    first = unique.group_by("session_date").aggregate([("ts", "min")])["ts_min"].to_pylist()
    return unique.num_rows, bad, quality.totals(days), Counter(x.astimezone(IST).strftime("%H:%M") for x in first)


def rebuild(lake: Lake, log=print, workers: int = 6) -> dict:
    """Remake clean bars and quality reports from the raw copies. Dhan is not called."""
    keys = sorted(k for k, _ in lake.store.list(RAW) if k.endswith(".jsonl.gz"))
    rep = {"files": len(keys), "rows": 0, "failed": 0, "failures": []}
    jobs: dict[str, list[str]] = {}
    for key in keys:                        # one job's files stay in date order; jobs run side by side
        jobs.setdefault(key.rsplit("/", 1)[0], []).append(key)
    lock, seen = threading.Lock(), Counter()

    def one_job(files: list[str]) -> None:
        for key in files:
            try:
                lines = gzip.decompress(lake.store.get(key)).decode().splitlines()
                head = json.loads(lines[0])
                fields = head["job"]
                if fields["window"]:
                    fields["window"] = tuple(date.fromisoformat(d) for d in fields["window"])
                rows = ingest(lake, Job(**fields), date.fromisoformat(head["from"]), date.fromisoformat(head["to"]),
                              [json.loads(x) for x in lines[1:]])[0]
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


# ---------------------------------------------------------------- running
class Runner:
    ledger_key = LEDGER_KEY

    def __init__(self, lake: Lake, api: DhanApi, start: date, end: date, workers: int = 6, max_bytes: int = MAX_BYTES,
                 retry_empty: bool = False, log=print):
        self.lake, self.api, self.start, self.end = lake, api, start, end
        self.workers, self.max_bytes, self.retry_empty, self.log = workers, max_bytes, retry_empty, log
        self._lock, self._stop, self._auth = threading.Lock(), threading.Event(), None
        self._saved = time.monotonic()
        self.opens: dict[str, Counter] = defaultdict(Counter)
        self.rep = Counter()
        self.flags: Counter = Counter()
        self.failures: list[str] = []

    def run(self, jobs: list[Job]) -> dict:
        used = sum(s for _, s in self.lake.store.list(""))
        if used > self.max_bytes:
            raise DhanError(f"{used / 1e9:.1f} GB is stored, above the {self.max_bytes / 1e9:.0f} GB storage limit set "
                            "to stay inside the free plan. Nothing was downloaded")
        raw = self.lake.store.get(self.ledger_key)
        self.ledger = json.loads(raw) if raw else {}
        self.total = len(jobs)
        try:
            with ThreadPoolExecutor(self.workers) as pool:
                list(pool.map(self._guard, jobs))
        finally:
            self._save()
        self.lake.build_catalog()
        if self._auth:
            raise self._auth
        return self.report()

    def report(self) -> dict:
        return {**{k: self.rep[k] for k in ("done", "skipped", "empty", "failed", "unfinished", "rows", "bad_bars")},
                "calls": self.api.calls, "flags": dict(self.flags), "failures": self.failures[:50],
                "session_open": {k: dict(v.most_common(4)) for k, v in self.opens.items()}}

    def _save(self) -> None:
        self.lake.store.put(self.ledger_key, json.dumps(self.ledger, sort_keys=True).encode())
        self._saved = time.monotonic()

    def _guard(self, job: Job) -> None:
        if self._stop.is_set():
            result, line = "unfinished", ""
        else:
            try:
                result, line = self._one(job)
            except OutOfBudget:
                self._stop.set()
                result, line = "unfinished", ""
            except DhanAuthError as e:
                self._auth = e
                self._stop.set()
                result, line = "unfinished", ""
            except Exception as e:          # one bad job must not lose the others
                result, line = "failed", f"{type(e).__name__}: {e}"
        with self._lock:
            self.rep[result] += 1
            if result == "failed":
                self.failures.append(f"{job.key}: {line}")
            if result in ("done", "empty", "failed"):
                n = sum(self.rep[k] for k in ("done", "skipped", "empty", "failed"))
                self.log(f"[{n}/{self.total}] {job.key}: {result}{', ' + line if line else ''}")
            if time.monotonic() - self._saved > 60:
                self._save()

    def _daily_answer(self, job: Job, start: date, end: date) -> dict:
        """Dhan's daily bars for the same days, to check the minute bars against. A refusal only skips the check."""
        body = {"securityId": job.security_id, "exchangeSegment": job.segment, "instrument": job.instrument,
                "expiryCode": 0, "oi": False, "fromDate": str(start), "toDate": str(end + timedelta(days=1))}
        try:
            response = self.api.post("charts/historical", body)
        except (OutOfBudget, DhanAuthError):
            raise
        except DhanError:
            response = None
        return {"path": "charts/historical", "body": body, "tags": {}, "response": response}

    def _one(self, job: Job) -> tuple[str, str]:
        start, end = job.span(self.start, self.end)
        with self._lock:
            old = self.ledger.get(job.key)
        if old and self.retry_empty and old["status"] == "empty":
            old = None
        if old and old["from"] <= str(start):
            if old["to"] >= str(end):
                return "skipped", ""
            if not job.window:              # an option window is one file, so it is always fetched whole
                start = date.fromisoformat(old["to"]) + timedelta(days=1)
            else:
                old = None
        else:
            old = None
        records = [{"path": path, "body": body, "tags": tags, "response": self.api.post(path, body)}
                   for path, body, tags in requests_for(job, start, end)]
        got = any(x["response"] is not None for x in records)
        if got and job.dataset in ("indices", "stocks"):
            records.append(self._daily_answer(job, start, end))
        if got:
            self.lake.store.put(*raw_copy(job, start, end, records))     # first, so nothing paid for is lost
        rows, bad, flags, opens = ingest(self.lake, job, start, end, records)
        prev = old or {"from": str(start), "rows": 0, "bad_bars": 0, "status": "empty"}
        entry = {"from": prev["from"], "to": str(end), "rows": prev["rows"] + rows, "bad_bars": prev["bad_bars"] + bad,
                 "status": "done" if rows else prev["status"], "security_id": job.security_id}
        with self._lock:
            self.ledger[job.key] = entry
            self.rep["rows"] += rows
            self.rep["bad_bars"] += bad
            self.flags.update(flags)
            if rows:
                self.opens[job.dataset] += opens
        return entry["status"], f"{rows:,} rows" + (f", {bad} bad bars left out" if bad else "")


def call_counts(jobs: list[Job], start: date, end: date) -> dict:
    """Calls to Dhan a download of these jobs needs, per dataset, counting one daily check for each share and index."""
    calls = Counter()
    for j in jobs:
        calls[j.dataset] += len(requests_for(j, *j.span(start, end))) + (j.dataset in ("indices", "stocks"))
    return dict(calls)


def universe(lake: Lake, api: DhanApi, master: dict, start: date, end: date, top: int = TOP_STOCKS,
             workers: int = 6, log=print) -> dict:
    """Every stock that was among the `top` by traded value in any 12 months of start..end.

    Traded value is close x volume added over the days of the year, from Dhan's daily bars. The choice is saved the
    first time and reused, so later runs keep the same stocks. Companies that Dhan no longer lists cannot be ranked.
    """
    saved = lake.store.get(UNIVERSE_KEY)
    if saved:
        return json.loads(saved)
    shares = sorted(master["shares"])
    if len(shares) < top:
        raise DhanError(f"only {len(shares)} company shares were found in Dhan's list, fewer than the {top} to choose")
    years, stop = [], end
    while stop >= start:
        try:
            prev = stop.replace(year=stop.year - 1)
        except ValueError:                  # 29 February
            prev = stop.replace(year=stop.year - 1, day=28)
        if prev < start - timedelta(days=2) and years:
            break                           # a leftover of a few days is not a year
        years.insert(0, (max(prev + timedelta(days=1), start), stop))
        stop = prev
    log(f"ranking {len(shares)} stocks by traded value")

    def value(sym: str):
        try:
            raw = api.post("charts/historical", {
                "securityId": master["stocks"][sym], "exchangeSegment": "NSE_EQ", "instrument": "EQUITY",
                "expiryCode": 0, "oi": False, "fromDate": str(years[0][0]), "toDate": str(end + timedelta(days=1))})
            out = [0.0] * len(years)
            if raw is None:
                return sym, out
            c = _columns(raw, ["close", "volume"])
            for day, px, vol in zip(_times(c["timestamp"])[1].to_pylist(), c["close"], c["volume"]):
                for i, (a, b) in enumerate(years):
                    if a <= day <= b:
                        out[i] += float(px or 0) * float(vol or 0)
            return sym, out
        except (OutOfBudget, DhanAuthError):
            raise
        except DhanError:
            return sym, None

    with ThreadPoolExecutor(workers) as pool:
        got = dict(pool.map(value, shares))
    bad = sorted(s for s, v in got.items() if v is None)
    if len(bad) > len(shares) * 0.02:
        raise DhanError(f"{len(bad)} of {len(shares)} stocks could not be ranked, so no list was saved. Run again")
    out = {"rule": f"top {top} by close x volume in each 12 months", "unranked": bad, "years": []}
    for i, (a, b) in enumerate(years):
        ranked = sorted((s for s, v in got.items() if v and v[i] > 0), key=lambda s: (-got[s][i], s))[:top]
        out["years"].append({"from": str(a), "to": str(b), "symbols": ranked})
    out["symbols"] = sorted({s for y in out["years"] for s in y["symbols"]})
    lake.store.put(UNIVERSE_KEY, json.dumps(out).encode())
    return out


def check_storage(lake: Lake) -> dict:
    """Prove that the bucket takes a write, a read, a listing and a delete, and say how full it is."""
    key, data = "dhan/storage-check.txt", b"Trading Labs storage check"
    lake.store.put(key, data)
    try:
        if lake.store.get(key) != data:
            raise DhanError("the bucket did not give back what was written to it")
        listing = lake.store.list("")
        if key not in {k for k, _ in listing}:
            raise DhanError("the bucket does not list the file that was written to it")
    finally:
        lake.store.delete(key)
    if lake.store.get(key) is not None:
        raise DhanError("the bucket did not delete the test file")
    return {"ok": True, "remote": lake.is_remote, "bytes_stored": sum(s for k, s in listing if k != key)}


# ---------------------------------------------------------------- command line
def five_years_before(d: date) -> date:
    try:
        return d.replace(year=d.year - 5)
    except ValueError:                      # 29 February
        return d.replace(year=d.year - 5, day=28)


def sample(api: DhanApi, master: dict, end: date, stock: str = "RELIANCE", log=print) -> dict:
    """The last 10 days and 10 days near the 5 year limit, into a temp folder. Nothing goes to the bucket."""
    out = {}
    old = five_years_before(end) + timedelta(days=7)
    for name, a, b in (("recent", end - timedelta(days=9), end), ("five_years_ago", old, old + timedelta(days=9))):
        jobs = plan(["indices", "stocks"] + (["futures"] if name == "recent" else []), master, a, b, [stock])
        jobs += plan(["options"], master, a, b)
        with tempfile.TemporaryDirectory() as tmp:
            r = Runner(Lake(tmp), api, a, b, log=log)
            out[name] = {"from": str(a), "to": str(b), **r.run(jobs)}
            out[name]["bytes"] = sum(s for _, s in r.lake.store.list(""))
    return out


def main(argv: list[str] | None = None) -> int:
    import argparse
    ap = argparse.ArgumentParser(prog="python -m engine.dhan_history", description="Dhan minute history to the lake")
    ap.add_argument("cmd", choices=("check-storage", "plan", "sample", "download", "rebuild"))
    ap.add_argument("--datasets", default="all", help="all, or some of " + ",".join(DATASETS))
    ap.add_argument("--start", type=date.fromisoformat, help="default: 5 years before the end")
    ap.add_argument("--end", type=date.fromisoformat, help="default: yesterday in India")
    ap.add_argument("--stocks-file", help="NSE symbols, one per line, in place of the 1,000 most traded in each year")
    ap.add_argument("--max-minutes", type=float, default=330)
    ap.add_argument("--retry-empty", action="store_true", help="ask again where Dhan had no data before")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "check-storage":
            print(json.dumps(check_storage(Lake.from_env()), indent=2))
            return 0
        if a.cmd == "rebuild":
            out = rebuild(Lake.from_env())
            print(json.dumps(out, indent=2))
            return 1 if out["failed"] else 0
        end = a.end or datetime.now(IST).date() - timedelta(days=1)
        start = a.start or five_years_before(end)
        if start > end:
            raise DhanError("the start date is after the end date")
        sets = DATASETS if a.datasets == "all" else tuple(x.strip() for x in a.datasets.split(","))
        if set(sets) - set(DATASETS):
            raise DhanError(f"datasets must be all or some of {', '.join(DATASETS)}")
        api = DhanApi("", "") if a.cmd == "plan" else DhanApi.from_env(max_minutes=a.max_minutes)
        master = parse_master(api.master())
        if a.cmd == "sample":
            out = sample(api, master, end)
            print(json.dumps(out, indent=2))
            return 1 if any(x["failed"] or x["unfinished"] for x in out.values()) else 0
        stocks = []
        if a.stocks_file and "stocks" in sets:
            with open(a.stocks_file, encoding="utf-8") as f:
                stocks = [s for s in (line.split("#")[0].strip().upper() for line in f) if s]
        lake = Lake.from_env() if a.cmd == "download" else None
        if "stocks" in sets and not stocks:
            if lake is None:
                print(f"{len(master['shares'])} stocks can be ranked. The choice is made when the download starts, "
                      "so stocks are not counted here.")
                sets = tuple(x for x in sets if x != "stocks")
            else:
                u = universe(lake, api, master, start, end)
                gone = [s for s in u["symbols"] if s not in master["stocks"]]
                stocks = [s for s in u["symbols"] if s in master["stocks"]]
                print(f"{len(stocks)} stocks chosen; {len(u['unranked'])} could not be ranked: {u['unranked']}")
                if gone:
                    print(f"warning: no longer in Dhan's list, so not updated: {', '.join(gone)}")
        jobs = plan(sets, master, start, end, stocks)
        if a.cmd == "plan":
            calls = call_counts(jobs, start, end)
            print(json.dumps({"from": str(start), "to": str(end), "jobs": len(jobs), "calls": calls,
                              "hours_at_4_a_second": round(sum(calls.values()) / 4 / 3600, 1)}, indent=2))
            return 0
        rep = Runner(lake, api, start, end, retry_empty=a.retry_empty).run(jobs)
        print(json.dumps(rep, indent=2))
        if rep["unfinished"]:
            print(f"{rep['unfinished']} jobs are left. Run the download again to continue.")
        return 1 if rep["failed"] else 0
    except (RuntimeError, ValueError, OSError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
