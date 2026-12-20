"""Market data lake: Parquet files in a Hive layout, queried with DuckDB.

Why Parquet + DuckDB: market data is append mostly, read by column and by time range, and runs to
many GB. Parquet stores it columnar and compressed (zstd), DuckDB scans it in place with filter and
partition pruning, and both are free with no server to run. The root can be a local folder or an
S3 compatible bucket (for example Cloudflare R2 or Backblaze B2) by setting LAKE_ROOT to s3://...

Layout (one dataset per folder; partition keys are folder names):

  bars/market=<m>/symbol=<s>/timeframe=<tf>/year=<yyyy>/data.parquet
  options/underlying=<u>/date=<yyyy-mm-dd>/data.parquet
  ticks/market=<m>/symbol=<s>/date=<yyyy-mm-dd>/data.parquet

Writes are idempotent: rows are merged into the existing partition, deduplicated on the key (the
newest write wins), sorted, validated, and the partition file is replaced atomically.
"""
from __future__ import annotations

import fcntl
import os
import re
import tempfile
from dataclasses import dataclass
from pathlib import Path

import warnings

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

# DuckDB 2 warns that DB-API arrow output copies rows; the copies here are small or unavoidable.
warnings.filterwarnings("ignore", message="Arrow output on a DB-API result")

SAFE = re.compile(r"^[A-Za-z0-9._\-]{1,64}$")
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
# A datetime that ends with Z or a UTC offset such as -05:00 is taken as an exact instant; tz then only sets
# the local session date. Datetimes without one are local time in tz.
_OFFSET_RE = r"\d{2}:\d{2}(:\d{2}(\.\d+)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)$"


class LakeError(ValueError):
    pass


def _check_key(name: str, value: str) -> str:
    if not SAFE.match(value):
        raise LakeError(f"{name} may only use letters, digits, dot, dash and underscore (got {value!r})")
    return value


@dataclass
class Lake:
    root: str

    @classmethod
    def from_env(cls) -> "Lake":
        return cls(os.environ.get("LAKE_ROOT", str(Path.home() / "trading-lab-data")))

    @property
    def is_remote(self) -> bool:
        return self.root.startswith("s3://")

    def _con(self) -> duckdb.DuckDBPyConnection:
        con = duckdb.connect()
        if self.is_remote:
            con.execute("INSTALL httpfs; LOAD httpfs;")
            for k, env in (("s3_endpoint", "S3_ENDPOINT"), ("s3_access_key_id", "S3_ACCESS_KEY_ID"),
                           ("s3_secret_access_key", "S3_SECRET_ACCESS_KEY"), ("s3_region", "S3_REGION")):
                if os.environ.get(env):
                    con.execute(f"SET {k} = ?", [os.environ[env]])
            con.execute("SET s3_url_style = 'path'")
        return con

    # ------------------------------------------------------------ bars
    def bars_partition(self, market: str, symbol: str, timeframe: str, year: int) -> str:
        if timeframe not in TIMEFRAMES:
            raise LakeError(f"timeframe must be one of {', '.join(TIMEFRAMES)}")
        return (f"{self.root}/bars/market={_check_key('market', market)}/symbol={_check_key('symbol', symbol)}"
                f"/timeframe={timeframe}/year={int(year)}/data.parquet")

    def write_bars(self, table: pa.Table, market: str, symbol: str, timeframe: str) -> dict:
        """Merge bars into the lake. Returns rows written per year and validation counts."""
        if self.is_remote:
            raise LakeError("writes go to a local root; sync the folder to your bucket (for example with rclone)")
        t = validate_bars(conform(table, BARS_SCHEMA))
        years = pc.year(t["session_date"])
        written = {}
        lock_dir = Path(self.root) / "bars"
        lock_dir.mkdir(parents=True, exist_ok=True)
        # One writer at a time per lake, so two ingests into the same partition cannot lose each other's rows.
        with open(lock_dir / ".write.lock", "w") as lk:
            fcntl.flock(lk, fcntl.LOCK_EX)
            written = self._write_years(t, years, market, symbol, timeframe)
        return {"rows_by_year": written, "rows_in": table.num_rows}

    def _write_years(self, t: pa.Table, years, market: str, symbol: str, timeframe: str) -> dict:
        written = {}
        for y in sorted(set(years.to_pylist())):
            part = t.filter(pc.equal(years, y))
            path = Path(self.bars_partition(market, symbol, timeframe, y))
            if path.exists():
                part = pa.concat_tables([pq.read_table(path, schema=BARS_SCHEMA), part])
            part = _dedupe_sort(part, ["ts"])
            validate_bars(part)
            _atomic_write(part, path)
            written[int(y)] = part.num_rows
        return written

    def read_bars(self, market: str, symbol: str, timeframe: str, start: str | None = None,
                  end: str | None = None, limit: int | None = None) -> pa.Table:
        glob = f"{self.root}/bars/market={_check_key('market', market)}/symbol={_check_key('symbol', symbol)}/timeframe={timeframe}/*/data.parquet"
        where, params = [], []
        if start:
            where.append("ts >= CAST(? AS TIMESTAMPTZ)")
            params.append(_utc_bound(start))
        if end:
            where.append("ts < CAST(? AS TIMESTAMPTZ)")
            params.append(_utc_bound(end))
        sql = (f"SELECT ts, session_date, open, high, low, close, volume, open_interest FROM read_parquet(?, hive_partitioning=false)"
               f"{' WHERE ' + ' AND '.join(where) if where else ''} ORDER BY ts")
        if limit:
            sql += f" LIMIT {int(limit)}"
        try:
            return self._con().execute(sql, [glob, *params]).to_arrow_table()
        except duckdb.IOException:
            return BARS_SCHEMA.empty_table()

    def resample_bars(self, market: str, symbol: str, source_tf: str, minutes: int,
                      start: str | None = None, end: str | None = None) -> pa.Table:
        """Aggregate bars to N minute bars inside each session_date, so no bar spans two sessions.

        Buckets are aligned to the session's first bar: bucket = floor((ts - first ts of the session) / N).
        open = first open, high = max, low = min, close = last close, volume = sum,
        open interest = last non empty value in the bucket.
        """
        if minutes < 1:
            raise LakeError("minutes must be at least 1")
        src = self.read_bars(market, symbol, source_tf, start, end, limit=MAX_RESAMPLE_SOURCE_ROWS + 1)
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
        """Every bars series in the lake: rows, first and last bar, sessions, and gaps in sessions."""
        glob = f"{self.root}/bars/*/*/*/*/data.parquet"
        try:
            rows = self._con().execute(f"""
                SELECT market, symbol, timeframe, count(*) AS rows, min(ts) AS first, max(ts) AS last,
                       count(DISTINCT session_date) AS sessions
                FROM read_parquet(?, hive_partitioning=true)
                GROUP BY market, symbol, timeframe ORDER BY market, symbol, timeframe""", [glob]).fetchall()
        except duckdb.IOException:
            return []
        return [{"market": m, "symbol": s, "timeframe": tf, "rows": n, "first": str(a), "last": str(b), "sessions": k}
                for m, s, tf, n, a, b, k in rows]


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
    con = duckdb.connect()
    con.register("t", t)
    k = ", ".join(keys)
    out = con.execute(f"SELECT * EXCLUDE (__i) FROM t QUALIFY row_number() OVER (PARTITION BY {k} ORDER BY __i DESC) = 1 ORDER BY {k}").to_arrow_table()
    return out.cast(t.schema.remove(t.schema.get_field_index("__i")))


def _atomic_write(t: pa.Table, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    os.close(fd)
    try:
        pq.write_table(t, tmp, compression="zstd", row_group_size=250_000)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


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
    con = duckdb.connect()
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
        raise LakeError(f"CSV is missing columns: {', '.join(sorted(missing))}")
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
