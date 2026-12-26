"""Market data lake: Parquet files in a Hive layout, queried with DuckDB.

Why Parquet + DuckDB: market data is append mostly, read by column and by time range, and runs to
many GB. Parquet stores it columnar and compressed (zstd), DuckDB scans it in place with filter and
partition pruning, and both are free with no server to run. The root can be a local folder or an
S3 compatible bucket (Hugging Face in production) by setting LAKE_ROOT to s3://...;
files are read into memory and queried with DuckDB, so no DuckDB extension is needed.

Layout (one dataset per folder; partition keys are folder names):

  bars/market=<m>/symbol=<s>/timeframe=<tf>/year=<yyyy>/data.parquet
  options/market=<m>/underlying=<u>/expiry=<yyyy-mm-dd>/data.parquet    every strike, see groww_history.py
  ticks/market=<m>/symbol=<s>/date=<yyyy-mm-dd>/data.parquet
  options_rolling/...                      Dhan strike-offset series, see dhan_history.py
  catalog/stats.json                       all partition stats in one file, built by bulk downloads

Writes are idempotent: rows are merged into the existing partition, deduplicated on the key (the
newest write wins), sorted, validated, and the partition object is replaced in one write.
"""
from __future__ import annotations

import fcntl
import json
import os
import re
import tempfile
from concurrent.futures import ThreadPoolExecutor, wait
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable

from .store import Store, StoreError, store_for

import warnings

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

# DuckDB 2 warns that DB-API arrow output copies rows; the copies here are small or unavoidable.
warnings.filterwarnings("ignore", message="Arrow output on a DB-API result")

SAFE = re.compile(r"^[A-Za-z0-9._\-]{1,64}$")
ON_DEMAND = ("coinbase",)      # not stored: read from Coinbase on every request, see coinbase.py
CRYPTO = ON_DEMAND             # trades around the clock: a session is one UTC day, a year has 365 days
TIMEFRAMES = ("1s", "5s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d")

BARS_SCHEMA = pa.schema([
    pa.field("ts", pa.timestamp("us", tz="UTC"), nullable=False),   # bar open time
    pa.field("session_date", pa.date32(), nullable=False),          # exchange trading date of the bar
    pa.field("open", pa.float64(), nullable=False),
    pa.field("high", pa.float64(), nullable=False),
    pa.field("low", pa.float64(), nullable=False),
    pa.field("close", pa.float64(), nullable=False),
    pa.field("volume", pa.float64(), nullable=False),               # float: crypto volume is fractional
    pa.field("open_interest", pa.float64(), nullable=True),         # futures and options only
])

OPTIONS_SCHEMA = pa.schema([
    pa.field("ts", pa.timestamp("us", tz="UTC"), nullable=False),
    pa.field("expiry", pa.date32(), nullable=False),
    pa.field("strike", pa.float64(), nullable=False),
    pa.field("right", pa.dictionary(pa.int8(), pa.string()), nullable=False),  # "C" or "P"
    pa.field("open", pa.float64(), nullable=True),
    pa.field("high", pa.float64(), nullable=True),
    pa.field("low", pa.float64(), nullable=True),
    pa.field("close", pa.float64(), nullable=False),
    pa.field("volume", pa.float64(), nullable=True),
    pa.field("open_interest", pa.float64(), nullable=True),
    pa.field("iv", pa.float64(), nullable=True),
    pa.field("underlying_price", pa.float64(), nullable=True),
])

TICKS_SCHEMA = pa.schema([
    pa.field("ts", pa.timestamp("ns", tz="UTC"), nullable=False),
    pa.field("price", pa.float64(), nullable=False),
    pa.field("size", pa.float64(), nullable=False),
    pa.field("side", pa.int8(), nullable=True),   # 1 buyer initiated, -1 seller initiated, null unknown
])


MAX_RESAMPLE_SOURCE_ROWS = 3_000_000
CATALOG_KEY = "catalog/stats.json"
# A datetime that ends with Z or a UTC offset such as -05:00 is taken as an exact instant; tz then only sets
# the local session date. Datetimes without one are local time in tz.
_OFFSET_RE = r"\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)$"


def _duck() -> duckdb.DuckDBPyConnection:
    """In memory DuckDB with its home and spill folder in the temp folder: serverless hosts are read only elsewhere."""
    tmp = tempfile.gettempdir()
    return duckdb.connect(config={"home_directory": tmp, "temp_directory": os.path.join(tmp, "duckdb")})


class LakeError(ValueError):
    pass


def _check_key(name: str, value: str) -> str:
    if not SAFE.match(value):
        raise LakeError(f"{name} may only use letters, digits, dot, dash and underscore (got {value!r})")
    return value


@dataclass
class Lake:
    root: str

    def __post_init__(self):
        self.store: Store = store_for(self.root)

    @classmethod
    def from_env(cls) -> "Lake":
        root = os.environ.get("LAKE_ROOT")
        if not root:
            if os.environ.get("VERCEL"):
                # A serverless disk is read only and wiped between requests, so a default local folder would
                # look empty on reads and fail on writes. Say what is missing instead.
                raise StoreError("not set up on this server. Set LAKE_ROOT to your bucket (s3://name) and the "
                                 "S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY settings, "
                                 "as docs/DEPLOY.md describes")
            root = str(Path.home() / "trading-lab-data")
        return cls(root)

    @property
    def is_remote(self) -> bool:
        return self.store.remote

    @staticmethod
    def _con() -> duckdb.DuckDBPyConnection:
        con = _duck()
        con.execute("SET TimeZone = 'UTC'")
        return con

    # ------------------------------------------------------------ bars
    @staticmethod
    def series_prefix(market: str, symbol: str, timeframe: str) -> str:
        if timeframe not in TIMEFRAMES:
            raise LakeError(f"timeframe must be one of {', '.join(TIMEFRAMES)}")
        return f"bars/market={_check_key('market', market)}/symbol={_check_key('symbol', symbol)}/timeframe={timeframe}/"

    def bars_partition(self, market: str, symbol: str, timeframe: str, year: int) -> str:
        return f"{self.series_prefix(market, symbol, timeframe)}year={int(year)}/data.parquet"

    def write_bars(self, table: pa.Table, market: str, symbol: str, timeframe: str) -> dict:
        """Merge bars into the lake. Returns rows per year partition after the merge.

        On a local root writes take a file lock. On a bucket there is no lock: the web app lets one
        ingest per series run at a time, which is what keeps a read, merge and write from losing rows.
        """
        if market in ON_DEMAND:
            raise LakeError(f"{market} is read live from Coinbase and is never stored; use another market key")
        t = validate_bars(conform(table, BARS_SCHEMA))
        years = pc.year(t["session_date"])
        if not self.is_remote:
            lock_dir = Path(self.root) / "bars"
            lock_dir.mkdir(parents=True, exist_ok=True)
            with open(lock_dir / ".write.lock", "w") as lk:
                fcntl.flock(lk, fcntl.LOCK_EX)
                written = self._write_years(t, years, market, symbol, timeframe)
        else:
            written = self._write_years(t, years, market, symbol, timeframe)
        return {"rows_by_year": written, "rows_in": table.num_rows}

    def replace_bars(self, table: pa.Table, market: str, symbol: str, timeframe: str) -> None:
        """Write a series whole, dropping what was stored before: for a series whose past prices change."""
        self.replace_bars_in_parts([table], market, symbol, timeframe)

    def replace_bars_in_parts(self, parts: Iterable[pa.Table], market: str, symbol: str, timeframe: str) -> None:
        """replace_bars for a series too big to hold at once. Each part holds whole session years, each year once."""
        if market in ON_DEMAND:
            raise LakeError(f"{market} is read live from Coinbase and is never stored; use another market key")
        kept: set[int] = set()
        for table in parts:
            t = _dedupe_sort(validate_bars(conform(table, BARS_SCHEMA)), ["ts"])
            years = pc.year(t["session_date"])
            for y in sorted(set(years.to_pylist())):
                if y in kept:
                    raise LakeError(f"session year {y} came in two parts")
                part = t.filter(pc.equal(years, y))
                key = self.bars_partition(market, symbol, timeframe, y)
                data = _parquet_bytes(part)
                self.store.put(key, data)
                _seen_stats.pop((self.root, key, len(data)), None)
                self.store.put(key.replace("data.parquet", "stats.json"), _stats_json(part))
                kept.add(int(y))
        for y, key in self._year_keys(market, symbol, timeframe):
            if y not in kept:
                self.store.delete(key)
                self.store.delete(key.replace("data.parquet", "stats.json"))

    def _write_years(self, t: pa.Table, years, market: str, symbol: str, timeframe: str) -> dict:
        written = {}
        for y in sorted(set(years.to_pylist())):
            part = t.filter(pc.equal(years, y))
            key = self.bars_partition(market, symbol, timeframe, y)
            old = self.store.get(key)
            if old is not None:
                part = pa.concat_tables([pq.read_table(pa.BufferReader(old), schema=BARS_SCHEMA), part])
            part = _dedupe_sort(part, ["ts"])
            validate_bars(part)
            data = _parquet_bytes(part)
            self.store.put(key, data)
            _seen_stats.pop((self.root, key, len(data)), None)
            self.store.put(key.replace("data.parquet", "stats.json"), _stats_json(part))
            written[int(y)] = part.num_rows
        return written

    def _year_keys(self, market: str, symbol: str, timeframe: str) -> list[tuple[int, str]]:
        out = []
        for key, _ in self.store.list(self.series_prefix(market, symbol, timeframe)):
            m = _YEAR_KEY.search(key)
            if m:
                out.append((int(m[1]), key))
        return sorted(out)

    def read_bars(self, market: str, symbol: str, timeframe: str, start: str | None = None,
                  end: str | None = None, limit: int | None = None, hours: str | None = None,
                  year: int | None = None) -> pa.Table:
        """`hours` ("09:15-15:30 Asia/Kolkata") keeps only the bars that open inside those exchange hours.
        `year` reads one stored file, which holds whole sessions."""
        window = parse_hours(hours) if hours else None
        if window and market in CRYPTO:
            raise LakeError("hours is for stored exchange data; crypto trades around the clock")
        s, e = (_utc_bound(start) if start else None), (_utc_bound(end) if end else None)
        if market in ON_DEMAND:
            from . import coinbase
            return coinbase.read_bars(market, symbol, timeframe, s, e, limit)
        lo = int(s[:4]) - 1 if s else None      # a session year can differ from the UTC year by one
        hi = int(e[:4]) + 1 if e else None
        tables, have, full_at = [], 0, None
        for y, key in self._year_keys(market, symbol, timeframe):    # ascending years
            if year is not None and y != year:
                continue
            if (lo is not None and y < lo) or (hi is not None and y > hi):
                continue
            # With a row limit, stop reading once later years cannot reach the first `limit` rows.
            # One extra year is read because a session year can hold bars from the previous UTC year.
            if limit and full_at is not None and y > full_at + 1:
                break
            data = self.store.get(key)
            if data is not None:
                t = pq.read_table(pa.BufferReader(data), schema=BARS_SCHEMA)
                tables.append(t)
                have += t.num_rows
                # Only without bounds or hours is every row read also a row returned, so the count is exact.
                if limit and not (s or e or window) and full_at is None and have >= limit:
                    full_at = y         # years are ascending, so the first `limit` rows are in hand

        if not tables:
            return BARS_SCHEMA.empty_table()
        con = self._con()
        con.register("b", pa.concat_tables(tables))
        where, params = [], []
        if s:
            where.append("ts >= CAST(? AS TIMESTAMPTZ)")
            params.append(s)
        if e:
            where.append("ts < CAST(? AS TIMESTAMPTZ)")
            params.append(e)
        sql = (f"SELECT ts, session_date, open, high, low, close, volume, open_interest FROM b"
               f"{' WHERE ' + ' AND '.join(where) if where else ''} ORDER BY ts")
        if limit and not window:
            sql += f" LIMIT {int(limit)}"
        t = con.execute(sql, params).to_arrow_table().cast(BARS_SCHEMA)
        if window:
            t = _in_hours(t, *window)
            t = t.slice(0, limit) if limit else t
        return t

    def years(self, market: str, symbol: str, timeframe: str) -> list[int]:
        """Years stored for a series. Empty for markets that are read on demand."""
        return [] if market in ON_DEMAND else [y for y, _ in self._year_keys(market, symbol, timeframe)]

    def resample_bars(self, market: str, symbol: str, source_tf: str, minutes: int,
                      start: str | None = None, end: str | None = None, hours: str | None = None,
                      year: int | None = None) -> pa.Table:
        """Aggregate bars to N minute bars inside each session_date, so no bar spans two sessions.

        Buckets are aligned to the session's first bar: bucket = floor((ts - first ts of the session) / N).
        open = first open, high = max, low = min, close = last close, volume = sum,
        open interest = last non empty value in the bucket. `hours` drops rows before bucketing, so the
        first bucket starts at the exchange open and not at a pre-open row.
        """
        if minutes < 1:
            raise LakeError("minutes must be at least 1")
        src = self.read_bars(market, symbol, source_tf, start, end, limit=MAX_RESAMPLE_SOURCE_ROWS + 1, hours=hours, year=year)
        if src.num_rows > MAX_RESAMPLE_SOURCE_ROWS:
            raise LakeError(f"more than {MAX_RESAMPLE_SOURCE_ROWS:,} source bars; narrow the date range")
        con = self._con()
        con.register("src", src)
        return con.execute(f"""
            WITH b AS (
              SELECT *, floor(epoch(ts - min(ts) OVER (PARTITION BY session_date)) / {int(minutes) * 60}) AS bucket
              FROM src)
            SELECT min(ts) AS ts, session_date,
                   arg_min(open, ts) AS open, max(high) AS high, min(low) AS low, arg_max(close, ts) AS close,
                   sum(volume) AS volume, arg_max(open_interest, ts) AS open_interest
            FROM b GROUP BY session_date, bucket ORDER BY ts""").to_arrow_table()

    # ------------------------------------------------------------ catalog
    def coverage(self) -> list[dict]:
        """Every bars series in the lake: rows, first and last bar, sessions, and bytes stored.

        Reads the small stats.json written next to each partition, so the cost does not grow with the
        size of the data. A partition without stats (written by an older version) is read once in full.
        """
        return [{k: d[k] for k in ("market", "symbol", "timeframe", "rows", "first", "last", "sessions", "bytes")}
                for d in self._series(None)[0]]

    def holdings(self, seconds: float = 8) -> dict:
        """What is stored, for the Data page: every bars series and every options expiry.

        During a bulk download thousands of partitions are not in the catalog yet and each needs one small read.
        Reads stop after `seconds`; a series that is not fully counted by then has rows, first, last and sessions
        None, and `uncounted` says how many there are. What was read is remembered, so the next call gets further.
        """
        with ThreadPoolExecutor(1) as pool:
            listed = pool.submit(self.store.list, "options/")
            series, uncounted = self._series(seconds)
            options = [{**m.groupdict(), "bytes": size} for key, size in listed.result() if (m := _EXPIRY_KEY.match(key))]
        return {"series": series, "options": options, "uncounted": uncounted,
                "as_of": datetime.now(timezone.utc).isoformat(timespec="seconds")}

    def option_expiry(self, market: str, underlying: str, expiry: str) -> dict | None:
        """The strikes of one options expiry, with bars and volume of the call and the put. None if not stored."""
        key = (f"options/market={_check_key('market', market)}/underlying={_check_key('underlying', underlying)}"
               f"/expiry={_check_key('expiry', expiry)}/data.parquet")
        data = self.store.get(key)
        if data is None:
            return None
        con = self._con()
        con.register("o", pq.read_table(pa.BufferReader(data), columns=["ts", "strike", "right", "volume"]))
        rows, first, last = con.execute("SELECT count(*), min(ts)::VARCHAR, max(ts)::VARCHAR FROM o").fetchone()
        strikes = con.execute("""
            SELECT strike, count(*) FILTER ("right" = 'C'), coalesce(sum(volume) FILTER ("right" = 'C'), 0),
                   count(*) FILTER ("right" = 'P'), coalesce(sum(volume) FILTER ("right" = 'P'), 0)
            FROM o GROUP BY strike ORDER BY strike""").fetchall()
        names = ("strike", "call_bars", "call_volume", "put_bars", "put_volume")
        return {"rows": rows, "first": first, "last": last, "strikes": [dict(zip(names, r)) for r in strikes]}

    def _series(self, seconds: float | None) -> tuple[list[dict], int]:
        """(series, how many are not fully counted). Without a time limit everything is counted or an error is raised."""
        saved = self.store.get(CATALOG_KEY)
        catalog = json.loads(saved) if saved else {}
        listing = self.store.list("bars/")
        stats_keys = {k for k, _ in listing if k.endswith("/stats.json")}
        parts = [(key, size, m) for key, size in listing if (m := _PART_KEY.match(key))]
        stats: dict[str, dict | None] = {}
        unread = []
        for key, size, _ in parts:
            entry = catalog.get(key)
            if entry and entry["bytes"] == size:     # unchanged since the catalog was built
                stats[key] = entry
            elif (self.root, key, size) in _seen_stats:
                stats[key] = _seen_stats[self.root, key, size]
            else:
                unread.append((key, size))

        def read(key: str, size: int) -> dict | None:
            skey = key.replace("data.parquet", "stats.json")
            raw = self.store.get(skey) if skey in stats_keys else None
            if raw is None:
                data = self.store.get(key)
                if data is None:
                    return None
                raw = _stats_json(pq.read_table(pa.BufferReader(data), columns=["ts", "session_date"]))
            st = json.loads(raw)
            _seen_stats[self.root, key, size] = st
            return st

        if unread:
            pool = ThreadPoolExecutor(min(16, len(unread)))
            try:
                jobs = {pool.submit(read, key, size): key for key, size in unread}
                for job in wait(jobs, timeout=seconds).done:
                    if seconds is None or job.exception() is None:
                        stats[jobs[job]] = job.result()
            finally:
                pool.shutdown(wait=False, cancel_futures=True)

        series: dict[tuple[str, str, str], dict] = {}
        for key, size, m in parts:
            st = stats.get(key)
            if key in stats and (st is None or not st["rows"]):     # deleted meanwhile, or empty
                continue
            k = (m["market"], m["symbol"], m["timeframe"])
            d = series.setdefault(k, {"rows": 0, "first": None, "last": None, "sessions": 0, "bytes": 0,
                                      "from_year": int(m["year"]), "counted": True})
            d["bytes"] += size
            d["to_year"] = int(m["year"])       # the listing is sorted, so years ascend
            if st is None:
                d["counted"] = False
                continue
            d["rows"] += st["rows"]
            d["sessions"] += st["sessions"]   # a session lives in one year partition, so sums do not double count
            d["first"] = st["first"] if d["first"] is None else min(d["first"], st["first"])
            d["last"] = st["last"] if d["last"] is None else max(d["last"], st["last"])
        out = []
        for (mk, sy, tf), d in sorted(series.items()):
            known = d["counted"]
            out.append({"market": mk, "symbol": sy, "timeframe": tf, "rows": d["rows"] if known else None,
                        "first": _fmt_ts(d["first"]) if known else None, "last": _fmt_ts(d["last"]) if known else None,
                        "sessions": d["sessions"] if known else None, "bytes": d["bytes"],
                        "from_year": d["from_year"], "to_year": d["to_year"]})
        return out, sum(d["rows"] is None for d in out)

    def build_catalog(self) -> int:
        """Put every partition's stats in one file, so coverage() does not read thousands of small objects.

        Called at the end of a bulk download. A partition written later no longer matches its size in the
        catalog, so coverage() reads that one's own stats.
        """
        saved = self.store.get(CATALOG_KEY)
        old = json.loads(saved) if saved else {}

        def entry_for(item: tuple[str, int]) -> tuple[str, dict | None]:
            key, size = item
            entry = old.get(key)
            if entry and entry["bytes"] == size:
                return key, entry
            raw = self.store.get(key.replace("data.parquet", "stats.json"))
            return key, None if raw is None else {**json.loads(raw), "bytes": size}

        parts = [x for x in self.store.list("bars/") if _PART_KEY.match(x[0])]
        with ThreadPoolExecutor(8) as pool:     # thousands of small reads on the first build
            out = {k: v for k, v in pool.map(entry_for, parts) if v is not None}
        self.store.put(CATALOG_KEY, json.dumps(out, sort_keys=True).encode())
        return len(out)

    # ------------------------------------------------------------ uploads
    def ingest_object(self, key: str, market: str, symbol: str, timeframe: str, tz: str,
                      session_cutover: str | None = None) -> dict:
        """Ingest a CSV that was uploaded to inbox/ (for example straight from the browser), then delete it."""
        if not _INBOX_KEY.match(key):
            raise LakeError("upload key must look like inbox/<owner>/<name>.csv")
        size = self.store.size(key)
        if size is None:
            raise LakeError("the uploaded file was not found; upload it again")
        if size > MAX_UPLOAD_BYTES:
            self.store.delete(key)
            raise LakeError(f"file is larger than {MAX_UPLOAD_BYTES // 1_000_000} MB")
        data = self.store.get(key)
        try:
            t = read_bars_csv(data, tz, session_cutover)
            out = self.write_bars(t, market, symbol, timeframe)
        finally:
            self.store.delete(key)
        return out


_YEAR_KEY = re.compile(r"/year=(\d{4})/data\.parquet$")
_PART_KEY = re.compile(r"^bars/market=(?P<market>[^/]+)/symbol=(?P<symbol>[^/]+)/timeframe=(?P<timeframe>[^/]+)/year=(?P<year>\d{4})/data\.parquet$")
_EXPIRY_KEY = re.compile(r"^options/market=(?P<market>[^/]+)/underlying=(?P<underlying>[^/]+)/expiry=(?P<expiry>\d{4}-\d{2}-\d{2})/data\.parquet$")
# Stats read outside the catalog, by lake root, partition and size: a partition that grew is read again.
_seen_stats: dict[tuple[str, str, int], dict] = {}
_INBOX_KEY = re.compile(r"^inbox/[A-Za-z0-9_\-]{1,64}/[A-Za-z0-9_\-]{1,64}\.csv$")
MAX_UPLOAD_BYTES = 100_000_000   # the CSV, its parsed table and the merged year must fit in 2 GB


def _stats_json(t: pa.Table) -> bytes:
    """Rows, first and last bar (UTC ISO) and session count of one partition."""
    if t.num_rows == 0:
        return json.dumps({"rows": 0, "first": None, "last": None, "sessions": 0}).encode()
    return json.dumps({"rows": t.num_rows, "first": pc.min(t["ts"]).as_py().isoformat(),
                       "last": pc.max(t["ts"]).as_py().isoformat(),
                       "sessions": len(pc.unique(t["session_date"]))}).encode()


def _fmt_ts(iso: str | None) -> str:
    return iso.replace("T", " ") if iso else ""


def _parquet_bytes(t: pa.Table) -> bytes:
    sink = pa.BufferOutputStream()
    pq.write_table(t, sink, compression="zstd", row_group_size=250_000)
    return sink.getvalue().to_pybytes()


# ---------------------------------------------------------------- helpers
def conform(table: pa.Table, schema: pa.Schema) -> pa.Table:
    """Select and cast the schema's columns. Missing nullable columns become nulls; missing required ones fail."""
    cols = []
    for f in schema:
        if f.name in table.column_names:
            cols.append(table[f.name].cast(f.type))
        elif f.nullable:
            cols.append(pa.nulls(table.num_rows, f.type))
        else:
            raise LakeError(f"missing required column {f.name}")
    return pa.Table.from_arrays(cols, schema=schema)


def validate_bars(t: pa.Table) -> pa.Table:
    """Reject, never repair: OHLC consistency, finite prices, non negative volume, no null keys."""
    if t.num_rows == 0:
        return t
    for c in ("ts", "session_date", "open", "high", "low", "close", "volume"):
        if t[c].null_count:
            raise LakeError(f"{t[c].null_count} null values in {c}")
    o, h, l, c, v = (t[x] for x in ("open", "high", "low", "close", "volume"))
    bad = pc.sum(pc.cast(pc.or_(pc.less(h, pc.max_element_wise(o, c)), pc.greater(l, pc.min_element_wise(o, c))), pa.int64())).as_py()
    if bad:
        raise LakeError(f"{bad} bars have high below open/close or low above open/close")
    if pc.sum(pc.cast(pc.less(v, 0), pa.int64())).as_py():
        raise LakeError("negative volume")
    for x in (o, h, l, c):
        if pc.sum(pc.cast(pc.invert(pc.is_finite(x)), pa.int64())).as_py():
            raise LakeError("non finite price")
    return t


def _dedupe_sort(t: pa.Table, keys: list[str]) -> pa.Table:
    """Keep the last occurrence of each key (newest write wins), sorted by key."""
    t = t.append_column("__i", pa.array(range(t.num_rows), pa.int64()))
    con = _duck()
    con.register("t", t)
    k = ", ".join(keys)
    out = con.execute(f"SELECT * EXCLUDE (__i) FROM t QUALIFY row_number() OVER (PARTITION BY {k} ORDER BY __i DESC) = 1 ORDER BY {k}").to_arrow_table()
    return out.cast(t.schema.remove(t.schema.get_field_index("__i")))


ALIASES = {"datetime": "dt", "date_time": "dt", "timestamp": "dt", "time": "dt", "date": "dt",
           "open": "open", "high": "high", "low": "low", "close": "close", "volume": "volume", "vol": "volume",
           "open_interest": "open_interest", "oi": "open_interest", "openinterest": "open_interest"}


def read_bars_csv(path_or_buf, tz: str, session_cutover: str | None = None) -> pa.Table:
    """Read a CSV with datetime, open, high, low, close, volume[, open_interest] in local exchange time.

    tz is the IANA zone of the timestamps (for example Asia/Kolkata or America/Chicago); they are
    stored in UTC. session_date is the local date, or with session_cutover="17:00" bars at or after
    17:00 local time belong to the next day's session (CME Globex style). A CSV with separate date
    and time columns should be joined into one datetime column first.
    """
    tmp = None if isinstance(path_or_buf, str) else _tmp_csv(path_or_buf)
    src = path_or_buf if tmp is None else tmp
    con = _duck()
    con.execute("SET TimeZone = 'UTC'")
    try:
        raw = con.execute("SELECT * FROM read_csv(?, header=true, auto_detect=true, all_varchar=true)", [src]).to_arrow_table()
    finally:
        if tmp is not None:
            os.unlink(tmp)
    rename, seen = {}, set()
    for c in raw.column_names:
        k = ALIASES.get(c.strip().lower())
        if k and k not in seen:
            rename[c] = k
            seen.add(k)
    missing = {"dt", "open", "high", "low", "close", "volume"} - seen
    if missing:
        names = ", ".join(sorted("date/time" if c == "dt" else c for c in missing))
        raise LakeError(f"CSV is missing columns: {names}")
    t = pa.table({rename[c]: raw[c] for c in raw.column_names if c in rename})
    cut = 0
    if session_cutover:
        if not re.match(r"^\d{1,2}:\d{2}$", session_cutover):
            raise LakeError("session_cutover must look like 17:00")
        hh, mm = (int(x) for x in session_cutover.split(":"))
        if hh > 23 or mm > 59:
            raise LakeError("session_cutover must be a valid time between 00:00 and 23:59")
        cut = hh * 60 + mm
    con.register("t", t)
    # Local times that occur twice (DST fall back) or never (spring forward) cannot be mapped to one UTC
    # instant without guessing, so the file is rejected with examples instead.
    bad = con.execute(f"""
        WITH n AS (SELECT CAST(dt AS TIMESTAMP) AS lt FROM t WHERE NOT regexp_matches(trim(dt), '{_OFFSET_RE}')), u AS (SELECT lt, timezone(?, lt) AS z FROM n)
        SELECT lt, CASE WHEN timezone(?, z) <> lt THEN 'does not exist' ELSE 'occurs twice' END AS why
        FROM u
        WHERE timezone(?, z) <> lt
           OR timezone(?, z - INTERVAL 1 HOUR) = lt OR timezone(?, z + INTERVAL 1 HOUR) = lt
           OR timezone(?, z - INTERVAL 30 MINUTE) = lt OR timezone(?, z + INTERVAL 30 MINUTE) = lt
        ORDER BY lt""", [tz] * 7).fetchall()
    if bad:
        ex = "; ".join(f"{r[0]} {r[1]}" for r in bad[:3])
        raise LakeError(f"{len(bad)} bars fall in a daylight saving change in {tz} and have no single UTC time ({ex}). "
                        "Export these bars in UTC or with an offset, then ingest with tz=UTC.")
    oi = "TRY_CAST(open_interest AS DOUBLE)" if "open_interest" in seen else "CAST(NULL AS DOUBLE)"
    out = con.execute(f"""
        WITH o AS (SELECT regexp_matches(trim(dt), '{_OFFSET_RE}') AS has_off, * FROM t),
        n AS (SELECT CASE WHEN has_off THEN CAST(trim(dt) AS TIMESTAMPTZ) ELSE timezone($tz, CAST(dt AS TIMESTAMP)) END AS utc_ts,
                     CASE WHEN has_off THEN timezone($tz, CAST(trim(dt) AS TIMESTAMPTZ)) ELSE CAST(dt AS TIMESTAMP) END AS local_ts,
                     * EXCLUDE (dt, has_off) FROM o)
        SELECT utc_ts AS ts,
               CAST(CASE WHEN {cut} > 0 AND hour(local_ts) * 60 + minute(local_ts) >= {cut}
                         THEN local_ts + INTERVAL 1 DAY ELSE local_ts END AS DATE) AS session_date,
               CAST(open AS DOUBLE) AS open, CAST(high AS DOUBLE) AS high, CAST(low AS DOUBLE) AS low,
               CAST(close AS DOUBLE) AS close, CAST(volume AS DOUBLE) AS volume, {oi} AS open_interest
        FROM n""", {"tz": tz}).to_arrow_table()
    ts = pc.cast(out["ts"], pa.timestamp("us", tz="UTC"))
    return out.set_column(0, "ts", ts)


_HOURS = re.compile(r"^(\d{2}):(\d{2})-(\d{2}):(\d{2}) (\S{1,64})$")


def parse_hours(v: str) -> tuple[int, int, str]:
    """"09:15-15:30 Asia/Kolkata" as (first minute, end minute, zone). The end is not included."""
    from zoneinfo import ZoneInfo
    m = _HOURS.match(v.strip())
    if not m:
        raise LakeError("hours must look like 09:15-15:30 Asia/Kolkata")
    h1, m1, h2, m2 = (int(m[i]) for i in range(1, 5))
    lo, hi = h1 * 60 + m1, h2 * 60 + m2
    if m1 > 59 or m2 > 59 or hi > 1440 or lo >= hi:
        raise LakeError("hours must start before they end, on one calendar day")
    try:
        ZoneInfo(m[5])
    except Exception as e:
        raise LakeError(f"unknown time zone {m[5]!r}") from e
    return lo, hi, m[5]


def _in_hours(t: pa.Table, lo: int, hi: int, tz: str) -> pa.Table:
    local = t["ts"].cast(pa.timestamp("us", tz=tz))
    minute = pc.add(pc.multiply(pc.hour(local), 60), pc.minute(local))
    return t.filter(pc.and_(pc.greater_equal(minute, lo), pc.less(minute, hi)))


def _utc_bound(v: str) -> str:
    """A bound with an offset is used as given; a naive date or datetime is read as UTC, whatever the host zone."""
    from datetime import datetime, timezone as _tz
    try:
        d = datetime.fromisoformat(str(v).strip().replace("Z", "+00:00"))
    except ValueError as e:
        raise LakeError(f"bad date or time: {v!r}") from e
    return (d if d.tzinfo else d.replace(tzinfo=_tz.utc)).isoformat()


def _tmp_csv(buf) -> str:
    fd, p = tempfile.mkstemp(suffix=".csv")
    with os.fdopen(fd, "wb") as f:
        f.write(buf.read() if hasattr(buf, "read") else buf)
    return p


def main(argv: list[str] | None = None) -> None:
    import argparse
    import json
    ap = argparse.ArgumentParser(prog="python -m engine.lake", description="Trading Lab market data lake")
    sub = ap.add_subparsers(dest="cmd", required=True)
    ing = sub.add_parser("ingest-bars", help="merge a bars CSV into the lake")
    ing.add_argument("csv")
    ing.add_argument("--market", required=True)
    ing.add_argument("--symbol", required=True)
    ing.add_argument("--timeframe", required=True, choices=TIMEFRAMES)
    ing.add_argument("--tz", required=True, help="IANA zone of the CSV timestamps, e.g. Asia/Kolkata")
    ing.add_argument("--session-cutover", help="local HH:MM after which bars belong to the next session")
    sub.add_parser("coverage", help="list every series in the lake")
    a = ap.parse_args(argv)
    lake = Lake.from_env()
    if a.cmd == "ingest-bars":
        t = read_bars_csv(a.csv, a.tz, a.session_cutover)
        print(json.dumps(lake.write_bars(t, a.market, a.symbol, a.timeframe), indent=2))
    else:
        print(json.dumps(lake.coverage(), indent=2, default=str))


if __name__ == "__main__":
    main()
