"""Pull NSE's end of day files into the lake, one polite request at a time, resumably.

  python -m engine.nse_history sample                     a few days, old and new, with a report; stores nothing
  python -m engine.nse_history download --datasets all    the real pull; run it again to continue or to update
  python -m engine.nse_history rebuild                    remake the clean tables from the raw copies
  python -m engine.nse_history coverage                   what is stored

NSE's terms of use forbid automated collection. The owner was told that and chose to run this for private research
(2026-12-24). So: one request a second, a name that says what this is, and a stop at the first refusal. A refusal is
never worked around (no borrowed cookies, no changed identity, no other route). NSE data goes only into the private
bucket: never into the repository, a log or a page other people can open.

Datasets:
  fo               every index future and option of a day: price, settlement, open interest (stock F&O is dropped)
  participant_oi   open interest of Client, DII, FII and Pro
  participant_vol  their traded contracts
  equity           every listed security's day with delivery quantity, so shares later delisted stay in

Layers:
  raw/nse/<dataset>/<year>/<day>.csv.gz   NSE's file (for fo, its index rows) as received
  nse/fo_index/year=Y/data.parquet        clean tables, remade from the raw copies
  nse/participant/data.parquet
  nse/equity/year=Y/data.parquet

A day's file is published after that day's close, so a test may only use it from the next session.
"""
from __future__ import annotations

import argparse
import csv
import gzip
import http.client
import io
import json
import re
import sys
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import pyarrow as pa
import pyarrow.parquet as pq

from .lake import Lake, _parquet_bytes

HOST = "https://nsearchives.nseindia.com"
USER_AGENT = "Mozilla/5.0 (compatible; trading-labs-research/1.0)"
LEDGER_KEY = "nse/ledger.json"
RAW = "raw/nse/"
GAP_SECONDS = 1.0
UDIFF_FROM = date(2024, 7, 8)             # NSE replaced the old F&O file on this day
RECENT_DAYS = 5                           # a file this new may simply not be out yet
IST = timezone(timedelta(hours=5, minutes=30))
STARTS = {"fo": date(2000, 6, 12), "participant_oi": date(2012, 1, 2), "participant_vol": date(2012, 1, 2),
          "equity": date(2019, 1, 1)}
DATASETS = tuple(STARTS)
SAMPLE_DAYS = tuple(date.fromisoformat(d) for d in
                    ("2026-12-23", "2024-07-08", "2024-07-05", "2020-01-02", "2012-01-02", "2001-01-02"))


class NseError(RuntimeError):
    pass


class Blocked(NseError):
    """NSE refused or stopped answering. The run ends; nothing is retried another way."""


class BadFile(NseError):
    pass


class OtherDay(BadFile):
    """NSE answered with another day's file."""


def url_of(dataset: str, day: date) -> str:
    mon = day.strftime("%b").upper()
    if dataset == "fo":
        if day >= UDIFF_FROM:
            return f"{HOST}/content/fo/BhavCopy_NSE_FO_0_0_0_{day:%Y%m%d}_F_0000.csv.zip"
        return f"{HOST}/content/historical/DERIVATIVES/{day.year}/{mon}/fo{day:%d}{mon}{day.year}bhav.csv.zip"
    if dataset == "participant_oi":
        return f"{HOST}/content/nsccl/fao_participant_oi_{day:%d%m%Y}.csv"
    if dataset == "participant_vol":
        return f"{HOST}/content/nsccl/fao_participant_vol_{day:%d%m%Y}.csv"
    return f"{HOST}/products/content/sec_bhavdata_full_{day:%d%m%Y}.csv"


def http_get(url: str) -> tuple[int, bytes, str | None]:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read(), r.headers.get("Last-Modified")
    except urllib.error.HTTPError as e:
        return e.code, b"", None


class Client:
    def __init__(self, get=http_get, sleep=time.sleep, gap: float = GAP_SECONDS):
        self.get, self.sleep, self.gap = get, sleep, gap
        self.calls, self.failures = 0, 0

    def fetch(self, url: str) -> tuple[bytes | None, str | None]:
        """(file, last modified). (None, None) when NSE has no such file. Raises Blocked."""
        for attempt in range(3):
            self.sleep(self.gap)
            self.calls += 1
            try:
                status, body, modified = self.get(url)
            except (OSError, TimeoutError, http.client.HTTPException) as e:     # a download cut half way is one
                status, body, modified = 0, b"", None
                reason = type(e).__name__
            else:
                reason = f"HTTP {status}"
            if status == 200:
                self.failures = 0
                return body, modified
            if status == 404:
                self.failures = 0
                return None, None
            if status in (401, 403):
                raise Blocked(f"NSE refused this server ({reason}) at {url}")
            if attempt < 2:
                self.sleep(60 if status == 429 else 5 * (attempt + 1))
        if status == 429:
            raise Blocked(f"NSE said too many requests at {url}")
        self.failures += 1
        if self.failures >= 3:
            raise Blocked(f"NSE stopped answering ({reason}) at {url}")
        raise NseError(f"{reason} at {url}")


# ---------------------------------------------------------------- reading NSE's files
def _text(body: bytes) -> str:
    return body.decode("utf-8-sig", errors="replace")


def _rows(text: str) -> list[list[str]]:
    # splitlines, because some of NSE's files end lines with a bare carriage return
    return [[c.strip() for c in r] for r in csv.reader(text.splitlines()) if any(c.strip() for c in r)]


def shape(body: bytes) -> str:
    """The first lines of an unreadable CSV with every digit hidden, to fix the reader without printing data."""
    return "\n".join("      | " + re.sub(r"\d", "#", ln[:300]) for ln in _text(body[:1500]).splitlines()[:4])


def _day_of(value: str) -> date | None:
    value = value.strip()
    for fmt in ("%Y-%m-%d", "%d-%b-%Y", "%d-%B-%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(value.title() if "%b" in fmt or "%B" in fmt else value, fmt).date()
        except ValueError:
            pass
    return None


def _titled(text: str) -> date | None:
    """The date in a participant file's "as on" title line, None when it has no readable one."""
    return title_date(next((ln for ln in text.splitlines()[:3] if "as on" in ln.lower()), ""))


def _header(rows: list[list[str]], *needed: str) -> int:
    for i, r in enumerate(rows[:5]):
        low = {_column(c) for c in r}                # 2012 files say CLIENT_TYPE, later ones Client Type
        if all(_column(n) in low for n in needed):
            return i
    raise BadFile(f"no header with {', '.join(needed)}")


def check(dataset: str, day: date, body: bytes) -> tuple[bytes, int]:
    """The raw bytes to keep (gzipped CSV) and their data rows. BadFile when this is not that day's file."""
    try:
        return _check(dataset, day, body)
    except (csv.Error, IndexError, KeyError, ValueError) as e:
        raise BadFile(f"could not be read ({type(e).__name__})") from e


def _check(dataset: str, day: date, body: bytes) -> tuple[bytes, int]:
    if body[:200].lstrip().startswith(b"<"):
        raise BadFile("a web page, not a file")
    if dataset == "fo":
        try:
            with zipfile.ZipFile(io.BytesIO(body)) as z:
                text = _text(z.read(z.namelist()[0]))
        except (zipfile.BadZipFile, IndexError) as e:
            raise BadFile("not a zip file") from e
        lines = text.splitlines()
        if not lines:
            raise BadFile("empty")
        head = next(csv.reader([lines[0]]))
        head = [c.strip() for c in head]
        if "TradDt" in head:
            kind, when, types = head.index("FinInstrmTp"), head.index("TradDt"), ("IDF", "IDO")
        elif "INSTRUMENT" in head:
            kind, when, types = head.index("INSTRUMENT"), head.index("TIMESTAMP"), ("FUTIDX", "OPTIDX")
        else:
            raise BadFile("unknown columns")
        keep = [lines[0]]
        for line in lines[1:]:
            cells = line.split(",")
            if len(cells) > max(kind, when) and cells[kind].strip() in types:
                if _day_of(cells[when]) != day:
                    raise OtherDay(f"holds {cells[when].strip()}, not {day}")
                keep.append(line)
        if len(keep) == 1:
            raise BadFile("no index rows")
        return gzip.compress(("\n".join(keep) + "\n").encode(), mtime=0), len(keep) - 1
    rows = _rows(_text(body))
    if dataset == "equity":
        i = _header(rows, "SYMBOL", "SERIES", "DATE1")
        data = rows[i + 1:]
        if not data:
            raise BadFile("no rows")
        inside = _day_of(data[0][[c.upper() for c in rows[i]].index("DATE1")])
        if inside is not None and inside != day:
            raise OtherDay(f"holds {inside}, not {day}")
        if inside is None:
            raise BadFile("no readable date")
    else:
        i = _header(rows, "Client Type")
        inside = _titled(_text(body))
        if inside is not None and inside != day:
            raise OtherDay(f"holds {inside}, not {day}")
        data = [r for r in rows[i + 1:] if r[0].upper() in ("CLIENT", "DII", "FII", "PRO", "TOTAL")]
        if len(data) < 5:
            raise BadFile("a participant is missing")
    if any(len(r) < sum(bool(c) for c in rows[i]) for r in data):
        raise BadFile("a row is cut short")
    return gzip.compress(body, mtime=0), len(data)


def _number(v: str) -> float | None:
    v = v.strip().replace(",", "")
    if v in ("", "-"):
        return None
    try:
        return float(v)
    except ValueError:
        return None


def _column(name: str) -> str:
    return "_".join(name.lower().split())


FO_TEXT = ("instrument", "symbol", "option_type", "format")
FO_NUMBERS = ("strike", "open", "high", "low", "close", "settle", "volume", "open_interest", "change_in_oi",
              "underlying", "lot_size")
FO_OLD = {"symbol": "SYMBOL", "strike": "STRIKE_PR", "open": "OPEN", "high": "HIGH", "low": "LOW", "close": "CLOSE",
          "settle": "SETTLE_PR", "volume": "CONTRACTS", "open_interest": "OPEN_INT", "change_in_oi": "CHG_IN_OI"}
FO_NEW = {"symbol": "TckrSymb", "strike": "StrkPric", "open": "OpnPric", "high": "HghPric", "low": "LwPric",
          "close": "ClsPric", "settle": "SttlmPric", "volume": "TtlTradgVol", "open_interest": "OpnIntrst",
          "change_in_oi": "ChngInOpnIntrst", "underlying": "UndrlygPric", "lot_size": "NewBrdLotQty"}


def fo_rows(day: date, raw: bytes) -> list[dict]:
    rows = _rows(_text(gzip.decompress(raw)))
    head, new = rows[0], "TradDt" in rows[0]
    names, out = (FO_NEW if new else FO_OLD), []
    for r in rows[1:]:
        c = dict(zip(head, r))
        kind = c["FinInstrmTp" if new else "INSTRUMENT"]
        option = c.get("OptnTp" if new else "OPTION_TYP", "")
        expiry = _day_of(c["XpryDt" if new else "EXPIRY_DT"])
        row = {"session_date": day, "instrument": "option" if kind in ("IDO", "OPTIDX") else "future",
               "symbol": c[names["symbol"]], "expiry": expiry,
               "option_type": option if option in ("CE", "PE", "CA", "PA") else "",
               "format": "udiff" if new else "legacy"}
        for k in FO_NUMBERS:
            row[k] = _number(c.get(names.get(k, ""), ""))
        if row["instrument"] == "future":
            row["strike"] = None
        out.append(row)
    return out


def participant_rows(day: date, report: str, raw: bytes, published: str | None) -> list[dict]:
    rows = _rows(_text(gzip.decompress(raw)))
    i = _header(rows, "Client Type")
    head = [_column(c) for c in rows[i]]
    out = []
    for r in rows[i + 1:]:
        if r[0].upper() in ("CLIENT", "DII", "FII", "PRO", "TOTAL"):
            row = {"session_date": day, "report": report, "client_type": r[0].upper(), "published": published}
            row.update({k: _number(v) for k, v in zip(head[1:], r[1:]) if k})
            out.append(row)
    return out


EQUITY = {"PREV_CLOSE": "prev_close", "OPEN_PRICE": "open", "HIGH_PRICE": "high", "LOW_PRICE": "low",
          "LAST_PRICE": "last", "CLOSE_PRICE": "close", "AVG_PRICE": "average", "TTL_TRD_QNTY": "volume",
          "TURNOVER_LACS": "turnover_lacs", "NO_OF_TRADES": "trades", "DELIV_QTY": "delivery_qty",
          "DELIV_PER": "delivery_pct"}


def equity_rows(day: date, raw: bytes) -> list[dict]:
    rows = _rows(_text(gzip.decompress(raw)))
    head = [c.upper() for c in rows[0]]
    out = []
    for r in rows[1:]:
        c = dict(zip(head, r))
        row = {"session_date": day, "symbol": c["SYMBOL"], "series": c["SERIES"]}
        row.update({new: _number(c.get(old, "")) for old, new in EQUITY.items()})
        out.append(row)
    return out


# ---------------------------------------------------------------- the pull
def _ledger(lake: Lake) -> dict:
    raw = lake.store.get(LEDGER_KEY)
    led = json.loads(raw) if raw else {}
    for d in DATASETS:
        led.setdefault(d, {"done": {}, "missing": [], "bad": {}})
    return led


def _save(lake: Lake, led: dict) -> None:
    lake.store.put(LEDGER_KEY, json.dumps(led, separators=(",", ":"), sort_keys=True).encode())


def raw_key(dataset: str, day: date) -> str:
    return f"{RAW}{dataset}/{day.year}/{day.isoformat()}.csv.gz"


def download(lake: Lake, client: Client, datasets, today: date, since: date | None = None,
             max_minutes: float = 330, clock=time.monotonic, say=print) -> dict:
    """Newest day first. What is stored or known to be missing is not asked again."""
    led, began = _ledger(lake), clock()
    missing = {d: set(led[d]["missing"]) for d in datasets}
    count = {d: {"stored": 0, "missing": 0, "bad": 0, "failed": 0} for d in datasets}
    day, floor = today, max(since or date.min, min(STARTS[d] for d in datasets))
    unsaved, bad_run, pages, stopped = 0, 0, 0, None

    def keep():
        for d in datasets:
            led[d]["missing"] = sorted(missing[d])
        _save(lake, led)

    try:
        while day >= floor:
            if clock() - began > max_minutes * 60:
                stopped = "time"
                break
            closed = False                      # a weekend with no F&O file has no other file either
            for d in datasets:
                iso = day.isoformat()
                if day < STARTS[d] or iso in led[d]["done"] or iso in missing[d]:
                    continue
                old = (today - day).days > RECENT_DAYS
                seen = led[d]["bad"].get(iso)
                if old and seen and seen.startswith("holds "):
                    continue                    # NSE answers some holidays with the day before: asked once is enough
                if closed:
                    body = modified = None
                else:
                    try:
                        body, modified = client.fetch(url_of(d, day))
                    except Blocked:
                        raise
                    except NseError as e:
                        say(f"{d} {iso}: {e}")
                        count[d]["failed"] += 1
                        continue
                if body is None:
                    closed = closed or (d == "fo" and day.weekday() >= 5 and old)
                    if old:
                        missing[d].add(iso)
                        count[d]["missing"] += 1
                        unsaved += 1
                    continue
                try:
                    kept, rows = check(d, day, body)
                except BadFile as e:
                    say(f"{d} {iso}: not stored, {e}")
                    if d.startswith("participant") and not isinstance(e, OtherDay):
                        say(shape(body))
                    elif str(e).startswith("no header"):
                        say(shape(body).split("\n")[0])
                    led[d]["bad"][iso] = str(e)
                    count[d]["bad"] += 1
                    unsaved += 1
                    bad_run += seen is None     # a day already known to be bad says nothing new about NSE
                    pages = pages + 1 if str(e).startswith("a web page") else 0
                    if pages >= 3:
                        raise Blocked(f"NSE is sending web pages instead of files, last {d} {iso}")
                    if bad_run >= 20:
                        raise Blocked(f"20 files in a row were not what was asked for, the last: {e}")
                    continue
                bad_run = pages = 0
                lake.store.put(raw_key(d, day), kept)
                led[d]["done"][iso] = {"rows": rows, "published": modified}
                led[d]["bad"].pop(iso, None)
                count[d]["stored"] += 1
                unsaved += 1
                if count[d]["stored"] % 100 == 1:
                    say(f"{d}: {count[d]['stored']} stored, now at {iso}")
            if unsaved >= 100:
                keep()
                unsaved = 0
            day -= timedelta(days=1)
    except Blocked as e:
        stopped = str(e)
    finally:                                    # also on an unexpected error: what was done is not asked again
        keep()
    return {"datasets": count, "requests": client.calls, "stopped": stopped, "reached": day.isoformat()}


def rebuild(lake: Lake, say=print) -> dict:
    """Clean tables from every raw copy, so a run that died before this step is made good by the next one."""
    led = _ledger(lake)
    want = {(d, int(day[:4])) for d in DATASETS for day in led[d]["done"]}
    out = {}

    def days(d, year=None):
        chosen = [x for x in sorted(led[d]["done"]) if year is None or x.startswith(f"{year}-")]
        with ThreadPoolExecutor(16) as pool:
            raws = pool.map(lambda x: lake.store.get(raw_key(d, date.fromisoformat(x))), chosen)
            for day, raw in zip(chosen, raws):
                if raw is None:
                    raise NseError(f"the raw copy of {d} {day} is gone")
                yield date.fromisoformat(day), raw, led[d]["done"][day]["published"]

    def write(key, tables):
        if tables:
            table = pa.concat_tables(tables, promote_options="default")
            lake.store.put(key, _parquet_bytes(table))
            out[key] = table.num_rows
            say(f"{key}: {table.num_rows:,} rows")

    def table(rows, schema=None):
        return pa.Table.from_pylist(rows, schema=schema)

    fo_schema = pa.schema([("session_date", pa.date32()), ("instrument", pa.string()), ("symbol", pa.string()),
                           ("expiry", pa.date32()), ("option_type", pa.string()), ("format", pa.string()),
                           *[(k, pa.float64()) for k in FO_NUMBERS]])
    eq_schema = pa.schema([("session_date", pa.date32()), ("symbol", pa.string()), ("series", pa.string()),
                           *[(k, pa.float64()) for k in EQUITY.values()]])
    for year in sorted(y for d, y in want if d == "fo"):
        write(f"nse/fo_index/year={year}/data.parquet",
              [table(fo_rows(day, raw), fo_schema) for day, raw, _ in days("fo", year)])
    for year in sorted(y for d, y in want if d == "equity"):
        write(f"nse/equity/year={year}/data.parquet",
              [table(equity_rows(day, raw), eq_schema) for day, raw, _ in days("equity", year)])
    if any(d.startswith("participant") for d, _ in want):
        parts = []
        for d, report in (("participant_oi", "oi"), ("participant_vol", "volume")):
            for day, raw, published in days(d):
                rows = participant_rows(day, report, raw, published)
                names = list(rows[0])
                parts.append(table(rows, pa.schema(
                    [(n, pa.date32() if n == "session_date" else
                      pa.string() if n in ("report", "client_type", "published") else pa.float64()) for n in names])))
        write("nse/participant/data.parquet", parts)
    return out


def coverage(lake: Lake) -> dict:
    led = _ledger(lake)
    out = {}
    for d in DATASETS:
        done = sorted(led[d]["done"])
        inside = [m for m in led[d]["missing"] if done and done[0] < m < done[-1]]
        out[d] = {"days": len(done), "first": done[0] if done else None, "last": done[-1] if done else None,
                  "missing_weekdays_inside": sum(date.fromisoformat(m).weekday() < 5 for m in inside),
                  # a day answered with another day's file is a holiday, not a file that could not be read
                  "bad": sum(not why.startswith("holds ") for why in led[d]["bad"].values())}
    return out


# ---------------------------------------------------------------- checking what is stored
INDEX_SIDES = ("future_index_long", "future_index_short", "option_index_call_long", "option_index_call_short",
               "option_index_put_long", "option_index_put_short")


def title_date(line: str) -> date | None:
    """The "as on" date in a participant file's title, however it is written."""
    for pattern, order in ((r'([A-Za-z]{3,9})\.? *(\d{1,2})[ ,"]+(\d{4})', (1, 0, 2)),
                           (r"(\d{1,2})[- ]([A-Za-z]{3,9})[-, ]+(\d{4})", (0, 1, 2)),
                           (r"(\d{1,2})[-/](\d{1,2})[-/](\d{4})", (0, 1, 2))):
        m = re.search(pattern, line)
        if m:
            d, mon, y = (m.groups()[i] for i in order)
            try:
                return datetime.strptime(f"{d} {mon[:3]} {y}", "%d %m %Y" if mon.isdigit() else "%d %b %Y").date()
            except ValueError:
                pass
    return None


def _titles(lake: Lake, led: dict, say) -> None:
    for d in ("participant_oi", "participant_vol"):
        days = sorted(led[d]["done"])
        with ThreadPoolExecutor(16) as pool:
            raws = pool.map(lambda x: lake.store.get(raw_key(d, date.fromisoformat(x))), days)
            wrong, undated, shapes = [], 0, {}
            for day, raw in zip(days, raws):
                text = _text(gzip.decompress(raw)) if raw else ""
                title = next((ln for ln in text.splitlines()[:3] if "as on" in ln.lower()), "")
                found = _titled(text)
                if found is None:
                    undated += 1
                    key = re.sub(r"\d", "#", title[:160]) or "(no title line)"
                    shapes[key] = shapes.get(key, 0) + 1
                elif found.isoformat() != day:
                    wrong.append(f"{day} holds {found}")
        say(f"{d}: {len(days)} files, {len(wrong)} with another day's title, {undated} with no date read")
        for line in wrong[:40]:
            say(f"    {line}")
        for key, n in sorted(shapes.items(), key=lambda kv: -kv[1])[:5]:
            say(f"    {n} x | {key}")


def _gaps(led: dict, say) -> None:
    have = {d: set(led[d]["done"]) for d in DATASETS}
    fo = sorted(have["fo"])
    if not fo:
        say("no F&O days stored")
        return

    def few(days):
        return f"{len(days)} " + " ".join(sorted(days)[-15:])

    say("F&O missing although another file of that day is stored: "
        + few({x for d in DATASETS[1:] for x in have[d]} - have["fo"]))
    for d in DATASETS[1:]:
        first = max(STARTS[d].isoformat(), min(have[d], default="9999"))
        say(f"{d} missing on stored F&O days since {first}: " + few({x for x in fo if x >= first} - have[d]))
    day, run, runs = date.fromisoformat(fo[0]), [], []
    while day <= date.fromisoformat(fo[-1]):
        if day.isoformat() in have["fo"]:
            if len(run) >= 4:
                runs.append(f"{run[0]} ({len(run)} weekdays)")
            run = []
        elif day.weekday() < 5:
            run.append(day.isoformat())
        day += timedelta(days=1)
    say(f"runs of 4 or more weekdays without an F&O file: {len(runs)} " + ", ".join(runs[-20:]))
    say(f"weekend sessions stored: {sum(date.fromisoformat(x).weekday() >= 5 for x in fo)}")


def _units(lake: Lake, led: dict, say) -> None:
    """F&O file totals over the participant totals of the same day. About 1 means contracts, about a lot size
    means units. A jump at the July 2024 format change would show here."""
    raw = lake.store.get("nse/participant/data.parquet")
    if raw is None:
        say("no participant table yet")
        return
    totals, parts = {}, {}
    for r in pq.read_table(pa.BufferReader(raw)).to_pylist():
        key = (r["session_date"], r["report"])
        if r["client_type"] == "TOTAL":
            totals[key] = r
        else:
            parts.setdefault(key, []).append(r)
    gaps: dict[str, float] = {}                 # day: largest share of a TOTAL the four participants miss it by
    for (day, rep), t in totals.items():
        for c in INDEX_SIDES:
            gap = abs(sum(p.get(c) or 0 for p in parts.get((day, rep), [])) - (t.get(c) or 0))
            if gap > 1:
                gaps[day.isoformat()] = max(gaps.get(day.isoformat(), 0), gap / max(t.get(c) or 0, 1))
    off = sorted(gaps)
    uneven = sorted({day.isoformat() for (day, rep), t in totals.items()
                     if abs((t.get("future_index_long") or 0) - (t.get("future_index_short") or 0)) > 1})
    say(f"days where the four participants do not add up to TOTAL: {len(off)} " + " ".join(off[-10:]))
    for year in sorted({x[:4] for x in off}):
        inside = sorted(gaps[x] for x in off if x.startswith(year))
        say(f"    {year}: {len(inside)} days, median gap {inside[len(inside) // 2]:.3%}, largest {inside[-1]:.3%}")
    say(f"days where index futures long and short totals differ: {len(uneven)} " + " ".join(uneven[-10:]))

    ratios: dict[tuple, list[float]] = {}
    for year in sorted({int(x[:4]) for x in led["fo"]["done"]}):
        data = lake.store.get(f"nse/fo_index/year={year}/data.parquet")
        if data is None:
            continue
        t = pq.read_table(pa.BufferReader(data),
                          columns=["session_date", "instrument", "format", "volume", "open_interest"])
        for r in t.group_by(["session_date", "instrument", "format"]).aggregate(
                [("volume", "sum"), ("open_interest", "sum")]).to_pylist():
            day, fut = r["session_date"], r["instrument"] == "future"
            cols = ("future_index_long",) if fut else ("option_index_call_long", "option_index_put_long")
            for rep, col, name in (("oi", "open_interest_sum", "oi"), ("volume", "volume_sum", "volume")):
                total = totals.get((day, rep))
                base = sum(total.get(c) or 0 for c in cols) if total else 0
                if base and r[col] is not None:
                    month = f"{day:%Y-%m}" if (2024, 4) <= (day.year, day.month) <= (2024, 10) else str(year)
                    ratios.setdefault((month, r["format"], r["instrument"], name), []).append(r[col] / base)
    say("F&O file total / participant total, median (period, format, instrument, field, value, days)")
    for key, values in sorted(ratios.items()):
        values.sort()
        say(f"    {' '.join(key)} {values[len(values) // 2]:.2f} {len(values)}")


def verify(lake: Lake, say=print) -> None:
    """Gaps, wrong-day participant files and units. Prints dates, counts and ratios, no market data."""
    led = _ledger(lake)
    say(json.dumps(coverage(lake)))
    _gaps(led, say)
    _titles(lake, led, say)
    _units(lake, led, say)


def sample(client: Client, datasets, say=print) -> dict:
    """Does NSE answer this server, and are the files what the loader expects? Prints names and counts, no data."""
    got = 0
    for day in SAMPLE_DAYS:
        for d in datasets:
            try:
                body, modified = client.fetch(url_of(d, day))
                if body is None:
                    say(f"{d} {day}: no file")
                    continue
                kept, rows = check(d, day, body)
                lines = gzip.decompress(kept).decode("utf-8-sig", errors="replace").splitlines()
                head = next((ln for ln in lines[:3] if ln.count(",") > 3), lines[0])
                say(f"{d} {day}: {rows} rows, {len(body):,} bytes, published {modified}\n    columns: {head}")
                got += 1
            except Blocked as e:
                say(str(e))
                return {"files": got, "stopped": str(e)}
            except BadFile as e:
                say(f"{d} {day}: {e}" + ("\n" + shape(body) if d != "fo" else ""))
            except NseError as e:
                say(f"{d} {day}: {e}")
    return {"files": got, "stopped": None}


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m engine.nse_history")
    p.add_argument("action", choices=["sample", "download", "rebuild", "coverage", "verify"])
    p.add_argument("--datasets", default="all", help="all, or some of " + ",".join(DATASETS))
    p.add_argument("--since", default="", help="oldest day to ask for, yyyy-mm-dd")
    p.add_argument("--max-minutes", type=float, default=330)
    a = p.parse_args(argv)
    datasets = DATASETS if a.datasets in ("all", "") else tuple(x.strip() for x in a.datasets.split(","))
    if set(datasets) - set(DATASETS):
        p.error(f"datasets are {', '.join(DATASETS)}")
    datasets = tuple(d for d in DATASETS if d in datasets)          # fo first: it tells whether a weekend traded
    if a.action == "sample":
        result = sample(Client(), datasets)
        print(json.dumps(result))
        return 1 if result["stopped"] or not result["files"] else 0
    lake = Lake.from_env()
    if a.action == "coverage":
        print(json.dumps(coverage(lake), indent=1))
        return 0
    if a.action == "verify":
        verify(lake)
        return 0
    if a.action == "rebuild":
        rebuild(lake)
        return 0
    since = date.fromisoformat(a.since) if a.since else None
    result = download(lake, Client(), datasets, datetime.now(IST).date(), since, a.max_minutes)
    rebuild(lake)
    print(json.dumps(result, indent=1))
    print(json.dumps(coverage(lake), indent=1))
    return 0 if result["stopped"] in (None, "time") else 1


if __name__ == "__main__":
    sys.exit(main())
