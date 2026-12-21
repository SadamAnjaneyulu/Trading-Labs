"""Download ICICI Breeze 1 minute history into the lake, resumably.

  python -m engine.breeze_history sample                     a few days now and 5 years ago into a temp folder
  python -m engine.breeze_history download                   indices and expired index futures
  python -m engine.breeze_history download --datasets stocks --stocks RELIANCE,TCS

Needs BREEZE_KEY and BREEZE_API_SESSION (the apisession value in the login redirect, new every day) and the lake
settings from store.py. The secret key is not needed, so nothing here can place an order.

What Breeze offers (ICICI's docs and SDK read 2026-12-21, not yet tested with a live account):
  100 calls a minute, 5,000 a day, at most 1,000 bars a call. Open, high, low, close, volume and open interest only:
  there is no historical order book. Prices are not adjusted for splits and bonuses.

Breeze bars are kept apart from Dhan's, under market=nse_breeze and market=bse_breeze, so the two never mix.
Expired futures need their exact expiry date. It is found by asking Breeze about each candidate day, never assumed.
breeze/ledger.json records each finished job (one series and month, or one futures contract).
"""
from __future__ import annotations

import argparse
import csv
import http.client
import io
import json
import os
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, timedelta

import pyarrow as pa

from . import quality
from .dhan_history import IST, MAX_BYTES, _good, _last_of_each, _per_day, five_years_before
from .lake import BARS_SCHEMA, Lake

LOGIN = "https://api.icicidirect.com/breezeapi/api/v1/customerdetails"
HISTORY = "https://breezeapi.icicidirect.com/api/v2/historicalcharts"
MASTER_URL = "https://directlink.icicidirect.com/MotherAppMaster/SecurityMaster.zip"
LEDGER_KEY = "breeze/ledger.json"
EXPIRY_KEY = "breeze/expiries.json"
MAX_CALLS = 4_900               # Breeze allows 5,000 a day
MAX_BARS = 1_000                # Breeze's most per call
SETTLED_DAYS = 30               # an empty answer about days older than this is remembered, not asked again
DATASETS = ("indices", "futures", "stocks")
# lake symbol: (cash market, derivatives market, Breeze stock code)
INDICES = {"NIFTY": ("NSE", "NFO", "NIFTY"), "BANKNIFTY": ("NSE", "NFO", "CNXBAN"), "SENSEX": ("BSE", "BFO", "BSESEN")}


class BreezeError(RuntimeError):
    pass


class BreezeAuthError(BreezeError):
    """The session does not work, so no later call can work either."""


class OutOfBudget(BreezeError):
    """The call or time budget is used up. What is stored stays, and the next run continues."""


def _send(url: str, headers: dict, body: bytes | None = None) -> tuple[int, bytes]:
    """A GET, with a JSON body where Breeze wants one."""
    req = urllib.request.Request(url, data=body, headers=headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


class BreezeApi:
    def __init__(self, key: str, api_session: str, send=_send, per_minute: float = 92, max_calls: int = MAX_CALLS,
                 max_minutes: float | None = None, sleep=time.sleep):
        self.key, self.api_session, self._send, self._sleep = key, api_session, send, sleep
        self._gap, self._next, self.max_calls, self.calls = 60.0 / per_minute, 0.0, max_calls, 0
        self._deadline = time.monotonic() + max_minutes * 60 if max_minutes else None
        self._token = None

    @classmethod
    def from_env(cls, **kw) -> "BreezeApi":
        key, session = (os.environ.get(k, "").strip() for k in ("BREEZE_KEY", "BREEZE_API_SESSION"))
        if not key or not session:
            raise BreezeAuthError("set BREEZE_KEY and BREEZE_API_SESSION")
        return cls(key, session, **kw)

    def _login(self) -> str:
        if not self._token:
            body = json.dumps({"SessionToken": self.api_session, "AppKey": self.key}).encode()
            status, raw = self._send(LOGIN, {"Content-Type": "application/json"}, body)
            try:
                self._token = json.loads(raw)["Success"]["session_token"]
            except (ValueError, KeyError, TypeError):
                raise BreezeAuthError(f"Breeze refused the login (HTTP {status}). Log in again, put the new "
                                      "apisession value in BREEZE_API_SESSION, and check BREEZE_KEY") from None
        return self._token

    def history(self, params: dict) -> list[dict]:
        """The bars for one request. An empty list means Breeze has none."""
        headers = {"Content-Type": "application/json", "X-SessionToken": self._login(), "apikey": self.key}
        url = f"{HISTORY}?{urllib.parse.urlencode(params)}"
        why = ""
        for attempt in range(5):
            if attempt:
                self._sleep(min(60, 2 ** attempt))
            now = time.monotonic()
            if self.calls >= self.max_calls:
                raise OutOfBudget("the call limit for this run is used up")
            if self._deadline and now >= self._deadline:
                raise OutOfBudget("the time limit for this run is used up")
            if self._next > now:
                self._sleep(self._next - now)
            self._next = max(now, self._next) + self._gap
            self.calls += 1
            try:
                status, raw = self._send(url, headers)
                out = json.loads(raw)
                error = str(out.get("Error") or "")
                code = int(out.get("Status") or status)
            except (OSError, ValueError, AttributeError, http.client.HTTPException) as e:
                why = type(e).__name__
                continue
            low = error.lower()
            if code in (401, 403) or "session" in low:
                raise BreezeAuthError(f"Breeze refused the session ({error or code})")
            if "limit" in low and "exceed" in low:
                raise OutOfBudget(f"Breeze says the rate limit is reached ({error})")
            if "no data" in low:
                return []
            if status == 429 or status >= 500 or code == 429 or code >= 500:
                why = error or f"HTTP {status}"
                continue
            if status != 200 or code != 200 or error or not isinstance(out.get("Success") or [], list):
                raise BreezeError(f"Breeze refused the request ({error or f'HTTP {code}'})")
            return out.get("Success") or []
        raise BreezeError(f"Breeze did not answer after 5 tries ({why})")


@dataclass(frozen=True)
class Job:
    dataset: str
    market: str             # name in the lake
    symbol: str             # name in the lake
    params: tuple           # the Breeze instrument fields
    start: date
    end: date

    @property
    def key(self) -> str:
        base = f"{self.dataset}/{self.market}/{self.symbol}"
        return base if self.dataset == "futures" else f"{base}/{self.start:%Y-%m}"


def months(start: date, end: date) -> list[tuple[date, date]]:
    """Calendar months touching start..end, each clipped to it."""
    out = []
    while start <= end:
        nxt = (start.replace(day=1) + timedelta(days=32)).replace(day=1)
        out.append((start, min(end, nxt - timedelta(days=1))))
        start = nxt
    return out


def chunks(start: date, end: date) -> list[tuple[date, date]]:
    """Back to back date ranges with at most two weekdays each, so a normal answer stays under 1,000 bars."""
    out, a, weekdays, d = [], start, 0, start
    while d <= end:
        weekdays += d.weekday() < 5
        if weekdays == 2 or d == end:
            out.append((a, d))
            a, weekdays = d + timedelta(days=1), 0
        d += timedelta(days=1)
    return out


def _iso(d: date, clock: str) -> str:
    return f"{d}T{clock}.000Z"


def fetch(api: BreezeApi, params: tuple, a: date, b: date, interval: str = "1minute") -> list[dict]:
    """All bars of a..b. An answer at the 1,000 limit may be cut short, so the range is split and asked again."""
    rows = api.history({**dict(params), "interval": interval, "from_date": _iso(a, "00:00:00"),
                        "to_date": _iso(b, "23:59:59")})
    if len(rows) < MAX_BARS or interval != "1minute":
        return rows
    if a == b:
        raise BreezeError(f"{a} returned {len(rows)} bars, the most Breeze sends, so some may be missing")
    mid = a + (b - a) // 2
    return fetch(api, params, a, mid) + fetch(api, params, mid + timedelta(days=1), b)


def _when(text: str) -> datetime:
    """Breeze sends exchange time with no zone."""
    return datetime.strptime(text[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=IST)


def bars(rows: list[dict], index: bool) -> pa.Table:
    def num(row, name, default=None):
        v = row.get(name)
        if v in (None, ""):
            return default
        try:
            return float(v)
        except (TypeError, ValueError):
            return None                                             # the price checks leave the bar out

    try:
        when = [_when(r["datetime"]) for r in rows]
        cols = {k: [num(r, k) for r in rows] for k in ("open", "high", "low", "close")}
        cols["volume"] = [num(r, "volume", 0.0 if index else None) for r in rows]     # an index does not trade
        cols["open_interest"] = [num(r, "open_interest") for r in rows]
    except (KeyError, TypeError, ValueError) as e:
        raise BreezeError(f"Breeze's answer is not in the expected shape ({e})") from e
    return pa.table({"ts": pa.array(when, pa.timestamp("us", tz="UTC")),
                     "session_date": pa.array([w.date() for w in when], pa.date32()),
                     **{k: pa.array(v, pa.float64()) for k, v in cols.items()}})


# ---------------------------------------------------------------- what to fetch
def _futures_params(derivatives: str, code: str, expiry: date) -> tuple:
    return (("stock_code", code), ("exch_code", derivatives), ("product_type", "futures"),
            ("expiry_date", _iso(expiry, "07:00:00")), ("right", "others"), ("strike_price", "0"))


def find_expiry(api: BreezeApi, derivatives: str, code: str, month: date) -> date | None:
    """The one day near the month's end on which a futures contract's daily bars stop.

    Every weekday from the 18th is asked. If more than one day fits, Breeze is not answering per expiry and the
    dates cannot be trusted.
    """
    found, d = [], month.replace(day=18)
    while d.month == month.month:
        if d.weekday() < 5:
            rows = fetch(api, _futures_params(derivatives, code, d), d - timedelta(days=7), d, "1day")
            if rows and max(_when(r["datetime"]).date() for r in rows) == d:
                found.append(d)
        d += timedelta(days=1)
    if len(found) > 1:
        raise BreezeError(f"{code} {month:%Y-%m}: {len(found)} days look like the expiry "
                          f"({', '.join(map(str, found))}), so none is trusted")
    return found[0] if found else None


def futures_jobs(api: BreezeApi, lake: Lake, start: date, end: date, months_held: int = 1,
                 problems: list | None = None, log=print, retry_empty: bool = False) -> list[Job]:
    """One job per expired contract, covering the `months_held` months up to its expiry."""
    saved = lake.store.get(EXPIRY_KEY)
    known = json.loads(saved) if saved else {}
    jobs = []
    for sym, (_, derivatives, code) in INDICES.items():
        first = start.replace(day=1)
        for _ in range(months_held):                     # earlier expiries mark where the first contract begins
            first = (first - timedelta(days=1)).replace(day=1)
        expiries: list[tuple[date, date | None]] = []
        for a, _b in months(first, end):
            key = f"{sym}/{a:%Y-%m}"
            if key not in known or (retry_empty and not known[key]):
                if (a.replace(day=1) + timedelta(days=32)).replace(day=1) > end + timedelta(days=1):
                    continue                             # not over yet
                try:
                    got = find_expiry(api, derivatives, code, a.replace(day=1))
                except (BreezeAuthError, OutOfBudget):
                    raise
                except BreezeError as e:
                    got = None
                    log(str(e))
                    failed = True
                else:
                    failed = False
                if not got and problems is not None:
                    problems.append(f"{key}: no expiry found")
                # A clean "nothing there" about an old month will not change. A refusal might, so it is not kept.
                if got or (not failed and _settled(_b)):
                    known[key] = str(got) if got else ""
                    lake.store.put(EXPIRY_KEY, json.dumps(known, sort_keys=True).encode())
            expiries.append((a, date.fromisoformat(known[key]) if known.get(key) else None))
        for i in range(months_held, len(expiries)):
            expiry, before = expiries[i][1], expiries[i - months_held][1]
            if not expiry or expiry < start:
                continue
            begins = before + timedelta(days=1) if before else expiries[i][0]
            jobs.append(Job("futures", f"{derivatives.replace('FO', 'SE').lower()}_breeze", f"{sym}_FUT_{expiry}",
                            _futures_params(derivatives, code, expiry), max(begins, start), min(expiry, end)))
    return jobs


def _settled(d: date) -> bool:
    return d < datetime.now(IST).date() - timedelta(days=SETTLED_DAYS)


def cash_jobs(dataset: str, start: date, end: date, stocks: dict | None = None) -> list[Job]:
    if dataset == "indices":
        series = [(sym, cash, code) for sym, (cash, _, code) in INDICES.items()]
    else:
        series = [(sym, "NSE", code) for sym, code in (stocks or {}).items()]
    return [Job(dataset, f"{exch.lower()}_breeze", sym,
                (("stock_code", code), ("exch_code", exch), ("product_type", "cash")), a, b)
            for sym, exch, code in series for a, b in months(start, end)]


def stock_codes(symbols: list[str], master: bytes) -> dict:
    """{NSE symbol: Breeze stock code} from ICICI's security master. An unknown symbol stops the run."""
    with zipfile.ZipFile(io.BytesIO(master)) as z:
        text = z.read("NSEScripMaster.txt").decode("utf-8-sig", "replace")
    codes = {}
    for row in csv.DictReader(io.StringIO(text), skipinitialspace=True):
        row = {(k or "").strip(' "'): (v or "").strip(' "') for k, v in row.items() if isinstance(v, str)}
        if "ExchangeCode" not in row or "ShortName" not in row:
            raise BreezeError("ICICI's security master has changed its columns")
        if row.get("Series", "EQ") == "EQ" and codes.setdefault(row["ExchangeCode"], row["ShortName"]) != row["ShortName"]:
            if row["ExchangeCode"] in symbols:
                raise BreezeError(f"ICICI lists {row['ExchangeCode']} under two codes")
    missing = [s for s in symbols if s not in codes]
    if missing:
        raise BreezeError(f"not in ICICI's NSE list: {', '.join(missing)}")
    return {s: codes[s] for s in symbols}


# ---------------------------------------------------------------- running
def lake_name(symbol: str) -> str:
    return "".join(c if c.isalnum() or c in ".-_" else "_" for c in symbol)


def ingest(lake: Lake, job: Job, start: date, rows: list[dict], daily_rows: list[dict]) -> tuple[int, int, Counter]:
    """Store clean bars and the series' quality report: (rows, bad bars, session opens)."""
    if not rows:
        return 0, 0, Counter()
    whole = bars(rows, job.dataset == "indices")
    good = _good(whole)
    bad = whole.num_rows - good.num_rows
    if not good.num_rows:
        raise BreezeError(f"all {bad} bars failed the price checks")
    unique = _last_of_each(good, ["ts"])
    symbol = lake_name(job.symbol)
    lake.write_bars(unique.cast(BARS_SCHEMA), job.market, symbol, "1m")
    try:
        daily = {_when(r["datetime"]).date(): (float(r["high"]), float(r["low"]), float(r.get("volume") or 0))
                 for r in daily_rows} or None
    except (KeyError, TypeError, ValueError):
        daily = None                                    # the check is skipped and the report says so
    key = f"quality/breeze/{job.market}/{symbol}.json"
    saved = lake.store.get(key)
    report = json.loads(saved) if saved else {"days": {}, "daily_check": False, "last_close": None}
    days, last = quality.check(unique, start, job.end, duplicates=_per_day(good) - _per_day(unique),
                               bad=_per_day(whole) - _per_day(good), daily=daily, volume=job.dataset == "stocks",
                               last_close=report["last_close"])
    report["days"] = {d: v for d, v in report["days"].items() if not str(start) <= d <= str(job.end)} | days
    newest = max((x for x in (report["last_close"], last) if x), key=lambda x: x[0], default=None)
    report |= {"daily_check": daily is not None, "last_close": newest, "totals": quality.totals(report["days"])}
    lake.store.put(key, json.dumps(report, sort_keys=True).encode())
    first = unique.group_by("session_date").aggregate([("ts", "min")])["ts_min"].to_pylist()
    return unique.num_rows, bad, Counter(x.astimezone(IST).strftime("%H:%M") for x in first)


def covered_to(job: Job, rows: list[dict], daily: list[dict], start: date, tries: int) -> date:
    """The last day this job can be called complete for. Later days are asked again on the next run."""
    have = {_when(r["datetime"]).date() for r in rows}
    dates = {_when(r["datetime"]).date() for r in daily}
    missing = [d for d in dates if start <= d <= job.end and d not in have]
    if missing:
        # asked twice already: Breeze does not have it, and the quality report says so
        return job.end if tries >= 2 and _settled(job.end) else min(missing) - timedelta(days=1)
    if daily and _settled(job.end):
        return job.end
    return max(have)


def run(lake: Lake, api: BreezeApi, jobs: list[Job], log=print, max_bytes: int = MAX_BYTES,
        retry_empty: bool = False) -> dict:
    """One job at a time: the rate limit leaves nothing for parallel calls to gain."""
    used = sum(s for _, s in lake.store.list(""))
    if used > max_bytes:
        raise BreezeError(f"{used / 1e9:.1f} GB is stored, above the {max_bytes / 1e9:.0f} GB free storage limit")
    saved = lake.store.get(LEDGER_KEY)
    ledger = json.loads(saved) if saved else {}
    rep = Counter()
    failures, opens = [], Counter()
    try:
        for n, job in enumerate(jobs, 1):
            start, old = job.start, ledger.get(job.key)
            if old and retry_empty and not old["rows"]:
                old = None
            if old and old["from"] <= str(start):
                if old["to"] >= str(job.end):
                    rep["skipped"] += 1
                    continue
                start = date.fromisoformat(old["to"]) + timedelta(days=1)
            else:
                old = None
            try:
                rows = [r for a, b in chunks(start, job.end) for r in fetch(api, job.params, a, b)]
                try:
                    daily = fetch(api, job.params, start, job.end, "1day") if rows else []
                except (BreezeAuthError, OutOfBudget):
                    raise
                except BreezeError as e:
                    log(f"{job.key}: no daily check ({e})")    # never throw the minute bars away for it
                    daily = []
                count, bad, first = ingest(lake, job, start, rows, daily)
            except (BreezeAuthError, OutOfBudget) as e:
                rep["unfinished"] = len(jobs) - n + 1
                log(f"stopped: {e}")
                if isinstance(e, BreezeAuthError):
                    failures.append(f"stopped: {e}")
                break
            except Exception as e:                      # one bad job must not lose the others
                rep["failed"] += 1
                failures.append(f"{job.key}: {type(e).__name__}: {e}")
                log(f"[{n}/{len(jobs)}] {failures[-1]}")
                continue
            # An empty answer about recent days is not recorded, so a later run asks again.
            if count or _settled(job.end):
                prev = old or {"from": str(start), "rows": 0, "bad_bars": 0, "tries": 0}
                tries = prev.get("tries", 0) + 1
                to = covered_to(job, rows, daily, start, tries) if count else job.end
                ledger[job.key] = {"from": prev["from"], "to": str(to), "rows": prev["rows"] + count,
                                   "bad_bars": prev["bad_bars"] + bad, "tries": 0 if to >= job.end else tries}
                lake.store.put(LEDGER_KEY, json.dumps(ledger, sort_keys=True).encode())
            rep["done" if count else "empty"] += 1
            rep["rows"] += count
            rep["bad_bars"] += bad
            opens += first
            log(f"[{n}/{len(jobs)}] {job.key}: {count:,} rows" + (f", {bad} bad bars left out" if bad else ""))
    finally:
        lake.build_catalog()
    return {**{k: rep[k] for k in ("done", "skipped", "empty", "failed", "unfinished", "rows", "bad_bars")},
            "calls": api.calls, "failures": failures[:50], "session_open": dict(opens.most_common(4))}


def sample(api: BreezeApi, end: date, log=print) -> dict:
    """What Breeze really returns: a few recent days and a few days 5 years ago, into a temp folder."""
    out = {}
    old = five_years_before(end) + timedelta(days=7)
    for name, a, b in (("recent", end - timedelta(days=6), end), ("five_years_ago", old, old + timedelta(days=6))):
        with tempfile.TemporaryDirectory() as tmp:
            lake = Lake(tmp)
            jobs = cash_jobs("indices", a, b) + cash_jobs("stocks", a, b, {"RELIANCE": "RELIND"})
            out[name] = {"from": str(a), "to": str(b), **run(lake, api, jobs, log=log),
                         "series": [{k: c[k] for k in ("market", "symbol", "rows", "first", "last")}
                                    for c in lake.coverage()]}
    # one expired contract per index: proves the expiry search and the expired futures data
    month = (end.replace(day=1) - timedelta(days=1)).replace(day=1)
    out["expired_futures"] = {}
    for sym, (_, derivatives, code) in INDICES.items():
        try:
            expiry = find_expiry(api, derivatives, code, month)
            rows = fetch(api, _futures_params(derivatives, code, expiry), expiry, expiry) if expiry else []
            out["expired_futures"][sym] = {"expiry": str(expiry), "bars_that_day": len(rows)}
        except (BreezeAuthError, OutOfBudget):
            raise
        except BreezeError as e:
            out["expired_futures"][sym] = {"error": str(e)}
    out["calls"] = api.calls
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m engine.breeze_history", description="Breeze minute history")
    ap.add_argument("cmd", choices=("sample", "download"))
    ap.add_argument("--datasets", default="indices,futures", help="some of " + ",".join(DATASETS))
    ap.add_argument("--stocks", default="", help="NSE symbols separated by commas, for the stocks dataset")
    ap.add_argument("--futures-months", type=int, choices=(1, 2, 3), default=1,
                    help="months of history per contract: 1 is the near month only")
    ap.add_argument("--start", type=date.fromisoformat, help="default: 5 years before the end")
    ap.add_argument("--end", type=date.fromisoformat, help="default: yesterday in India")
    ap.add_argument("--retry-empty", action="store_true", help="ask again where Breeze had no data before")
    ap.add_argument("--max-minutes", type=float, default=330)
    a = ap.parse_args(argv)
    try:
        end = a.end or datetime.now(IST).date() - timedelta(days=1)
        start = a.start or five_years_before(end)
        sets = tuple(x.strip() for x in a.datasets.split(",") if x.strip())
        if start > end or not sets or set(sets) - set(DATASETS):
            raise BreezeError(f"use a start before the end, and datasets from {', '.join(DATASETS)}")
        symbols = [s.strip().upper() for s in a.stocks.split(",") if s.strip()]
        if "stocks" in sets and not symbols:
            raise BreezeError("name the stocks with --stocks: Breeze's daily limit is too low to take them all")
        api = BreezeApi.from_env(max_minutes=a.max_minutes)
        if a.cmd == "sample":
            out = sample(api, end)
            print(json.dumps(out, indent=2))
            return 1 if any(out[k]["failures"] for k in ("recent", "five_years_ago")) else 0
        lake = Lake.from_env()
        jobs = cash_jobs("indices", start, end) if "indices" in sets else []
        if "stocks" in sets:
            with urllib.request.urlopen(MASTER_URL, timeout=90) as r:
                jobs += cash_jobs("stocks", start, end, stock_codes(symbols, r.read()))
        problems: list[str] = []
        if "futures" in sets:
            try:
                jobs += futures_jobs(api, lake, start, end, a.futures_months, problems, retry_empty=a.retry_empty)
            except OutOfBudget as e:
                print(f"stopped while finding expiry dates: {e}. Run again to continue.")
                return 1
        rep = run(lake, api, jobs, retry_empty=a.retry_empty)
        rep["missing_expiries"] = problems
        print(json.dumps(rep, indent=2))
        if rep["unfinished"]:
            print(f"{rep['unfinished']} jobs are left. Log in again tomorrow and run the download to continue.")
        return 1 if rep["failures"] or problems else 0
    except (RuntimeError, ValueError, OSError, zipfile.BadZipFile) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
