# Data architecture

Two stores, chosen by the shape of the data, both free to run.

| Store | Holds | Why |
| --- | --- | --- |
| Parquet files, queried with DuckDB (the market data lake) | Bars, ticks, option chains, large search results | Append mostly, read by time range, many GB. Columnar files compress 5 to 10 times and DuckDB scans them faster than a row database, with no server to run |
| Postgres | Users, strategies, trades, ledger, gates, rule sets, instruments, saved runs, search run summaries | Small, relational, edited one row at a time, needs per user scoping and transactions |

The rule: if a dataset grows with time and is read in bulk by symbol and date range, it goes to the lake. If it is edited by a person, joined to a user, or has to be consistent across tables, it goes to Postgres.

## Market data lake

Root: `LAKE_ROOT`, either a local folder (`/data/lake` in docker compose) or a bucket (`s3://bucket/lake` on Hugging Face, see [DEPLOY.md](DEPLOY.md)). Layout, one folder level per key so a query only opens the files it needs:

```
bars/market=cme/symbol=MNQ/timeframe=1m/year=2025/data.parquet
bars/market=cme/symbol=MNQ/timeframe=1m/year=2025/stats.json    (rows, first and last bar, sessions)
inbox/<user>/<id>.csv                                           (uploads waiting to be merged)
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
- Re-ingesting the same bars is safe: rows are merged by `ts` and the newest write wins. On disk a write goes to a temporary file that is renamed into place under a file lock; in a bucket one PUT replaces the object whole, and the web app lets only one ingest per series run at a time, so a parallel upload never loses rows.
- Each partition has a small `stats.json` next to it, so the coverage table reads a few hundred bytes per year instead of the data itself.
- The Data page (`/lake/holdings`) reads the stats that are not in `catalog/stats.json` yet for at most 8 seconds, and shows the rest as not counted. It never writes to the bucket.
- Resampling (for example 1 minute to 5 minutes) happens inside each session, aligned to the session's first bar, so no bar spans two sessions.

Load from the Market data page (admin only; with a bucket the browser uploads the file straight to `inbox/` with a 10 minute signed link, up to 100 MB, and the engine merges it and deletes it), or from the command line (no size limit, but not while web uploads run on the same bucket):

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

The full free setup, with the limits of each service and what happens when one is reached, is in [DEPLOY.md](DEPLOY.md): Vercel for the web app and the engine, Neon for Postgres, a Hugging Face bucket for the lake, GitHub Actions for backups.

| Need | Free option | Limit to know |
| --- | --- | --- |
| Lake in the cloud | Hugging Face bucket | 100 GB private storage free with no card |
| Lake in the cloud, many reads | Cloudflare R2 | 10 GB free and free downloads, but turning R2 on asks for a card |
| Lake on one machine | Local disk or a mounted volume | Your disk size |
| Postgres | Neon Free | 1 GB per project, 100 compute hours a month |

Check free tier limits on each provider's pricing page before you rely on them; they change.
