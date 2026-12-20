# Data architecture

Two stores, chosen by the shape of the data, both free to run.

| Store | Holds | Why |
| --- | --- | --- |
| Parquet files, queried with DuckDB (the market data lake) | Bars, ticks, option chains, large search results | Append mostly, read by time range, many GB. Columnar files compress 5 to 10 times and DuckDB scans them faster than a row database, with no server to run |
| Postgres | Users, strategies, trades, ledger, gates, rule sets, instruments, saved runs, search run summaries | Small, relational, edited one row at a time, needs per user scoping and transactions |

The rule: if a dataset grows with time and is read in bulk by symbol and date range, it goes to the lake. If it is edited by a person, joined to a user, or has to be consistent across tables, it goes to Postgres.

## Market data lake

Root: `LAKE_ROOT` (default `/data/lake` in docker compose). Layout, one folder level per key so a query only opens the files it needs:

```
bars/market=cme/symbol=MNQ/timeframe=1m/year=2025/data.parquet
bars/market=nse/symbol=NIFTYFUT/timeframe=1m/year=2025/data.parquet
options/market=nse/underlying=NIFTY/date=2025-01-02/data.parquet      (schema ready, loader to come)
ticks/market=cme/symbol=MNQ/date=2025-01-02/data.parquet              (schema ready, loader to come)
```

Files are zstd compressed. One year of 1 minute bars for one futures contract is about 350k rows and roughly 5 to 8 MB on disk.

### Bars schema

| Column | Type | Notes |
| --- | --- | --- |
| ts | timestamp(us, UTC) | Bar open time, always UTC, never local |
| session_date | date | Trading session the bar belongs to, in exchange time; with a cutover such as 17:00, later bars belong to the next day (CME Globex) |
| open, high, low, close | float64 | Checked: low ≤ open, close ≤ high, all finite |
| volume | float64 | At least 0; float so fractional crypto volume fits |
| open_interest | float64, nullable | Empty when the source has none |

The year partition is the year of `session_date`, so a session never splits across two files.

### Option chain schema

| Column | Type | Notes |
| --- | --- | --- |
| ts | timestamp(us, UTC) | Snapshot time |
| expiry | date | |
| strike | float64 | |
| right | dictionary string | C or P |
| open, high, low | float64, nullable | |
| close | float64 | |
| volume, open_interest, iv, underlying_price | float64, nullable | |

The underlying is a folder key, not a column.

### Tick schema

| Column | Type | Notes |
| --- | --- | --- |
| ts | timestamp(ns, UTC) | |
| price, size | float64 | |
| side | int8, nullable | 1 buyer initiated, -1 seller initiated, empty when unknown |

### Ingest rules

- Timestamps without an offset are local time in the zone you give (for example `Asia/Kolkata`, `America/Chicago`) and are converted to UTC. Timestamps that carry `Z` or an offset such as `-05:00` are taken as exact instants.
- Local times that occur twice or not at all because of a daylight saving change are rejected with examples, never guessed. Export those bars in UTC or with an offset.
- Re-ingesting the same bars is safe: rows are merged by `ts` and the newest write wins. Writes go to a temporary file and are renamed into place, under a lock, so a failed or parallel ingest never leaves a half written or overwritten file.
- Resampling (for example 1 minute to 5 minutes) happens inside each session, aligned to the session's first bar, so no bar spans two sessions.

Load from the command line (no size limit) or from the Market data page (up to 20 MB per file, admin only):

```bash
python -m engine.lake ingest-bars mnq_1m.csv --market cme --symbol MNQ --timeframe 1m --tz America/Chicago --session-cutover 17:00
python -m engine.lake coverage
```

## Postgres

| Table | Holds | Key types |
| --- | --- | --- |
| Strategy | One row per strategy: market, stage, metrics blocks as JSON, DSR inputs, days per year | text ids, jsonb metrics, int daysPerYear |
| Trade | One row per trade of a strategy's saved backtest | bigint id, date day, int secs and seq for ordering, double pnl, mae, mfe (nullable); index on (strategyId, day, secs, seq) |
| Instrument | Contract specs per user: exchange, currency, time zone, session cutover, tick size, point value, lot size | unique (userId, market, symbol) |
| SearchRun | One row per parameter search: the grid, number of combinations, dataset, summary, and paths to the full results in the lake | jsonb grid and summary, text paths |
| LedgerEntry, RuleSet, Settings, FundedRun | Research ledger, prop rule sets, gate thresholds, saved Monte Carlo runs | as before |

Trades moved out of a text column into the `Trade` table, so each trade is typed, validated once, and can be queried. Old strategies keep working: their legacy text is read until the next save replaces it.

## Free hosting

| Need | Free option | Limit to know |
| --- | --- | --- |
| Lake on one machine | Local disk or a mounted volume | Your disk size |
| Lake in the cloud | Cloudflare R2 | 10 GB stored free, no egress fees |
| Lake in the cloud, larger | Backblaze B2 | 10 GB free, then low per GB pricing |
| Postgres | Neon or Supabase free tier, or the docker compose Postgres | Free tiers cap storage around 0.5 GB, plenty for strategies and trades |

Set `LAKE_ROOT=s3://bucket/lake` with `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` and `S3_REGION` to read the lake straight from R2 or B2. Writes go to a local root; sync that folder to the bucket (for example `rclone sync /data/lake r2:bucket/lake`).

Check free tier limits on each provider's pricing page before you rely on them; they change.
