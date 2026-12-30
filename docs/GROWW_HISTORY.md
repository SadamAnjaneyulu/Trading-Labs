# Groww minute history

`services/engine/engine/groww_history.py` downloads 1 minute history from Groww's trading API, from January 2020, into
the private Hugging Face bucket the web app, bulk backtests and backups use. It replaces the Dhan plan
([DHAN_HISTORY.md](DHAN_HISTORY.md)).

## Order of work

1. Add the repository secrets `GROWW_API_KEY` and `GROWW_API_SECRET` (the four `HF_*` ones are already needed).
2. Approve the key on <https://groww.in/trade-api/api-keys>. **Groww wants this every day**, and a login ends at
   06:00 IST.
3. Actions, **Groww history**, action `sample`: a few recent days and a few days of January 2020, into a temp folder.
4. Action `download` with datasets `indices,futures`, then `stocks`, then `options`. A run stops after 5.5 hours.
   Run it again to continue: finished parts are skipped. Later runs fetch only new days.

`all` runs the main data first (the three indices, their futures, the top stocks, their options) and then everything
else Groww has except stock futures and options: other indices and their derivatives (`other-indices`,
`other-futures`, `other-options`) and `other-stocks`: every other NSE share including SME, ETFs, and shares only BSE
lists. Bonds and mutual fund units are left out. A run stops when the bucket reaches 90 GB.

`plan` lists the expiries and contracts and estimates the calls, without downloading bars.

## How the data is kept

| Layer | Path in the bucket | What it is |
| --- | --- | --- |
| Raw | `raw/groww/<job>/<from>_<to>.jsonl.gz` | Groww's answers as received |
| Clean | `bars/market=<nse or bse>/symbol=<s>/timeframe=1m` | indices, stocks, futures (`NIFTY_FUT_<expiry>`, with open interest) |
| Clean | `options/market=<m>/underlying=<u>/expiry=<date>/data.parquet` | every strike of one expiry: strike, right, OHLC, volume, open interest |
| Quality | `quality/<job>.json` | What looks wrong, per date |
| Index | `catalog/stats.json` | One file listing every bars partition |

`rebuild` remakes the clean bars and reports from the raw copies, without Groww.
`coverage` lists which of the chosen stocks are saved, how far back they go and which of the most traded are
missing. It also rebuilds the catalog, which a cancelled download does not. It needs no Groww login.

## What to know before backtesting

- **Rows outside market hours are kept** (your choice). Groww sends rows from about 09:00 to 15:59. The backtest engine
  treats a day's first bar as its open, so gap and opening-range strategies will see the pre-open row as the open
  unless the request sets `hours`, for example `09:15-15:30 Asia/Kolkata`. Every research tool takes it, and it applies
  before bars are resampled. The quality report counts these rows as `off_session`.
- **A row with volume but no price is not a bar.** Stocks have these before the open. They stay in the raw copy and are
  counted as `no_price`.
- **Index volume is 0.** Groww sends none.
- **Which stocks.** Every NSE company share (series EQ or BE) that was among the 1,000 most traded by value
  (close x volume) in any calendar year from 2020. The list is chosen on the first download and saved in
  `groww/universe.json` with each year's list. To avoid hindsight, a backtest should use the list of the year before.
- **Delisted stocks are missing,** because the instrument list holds current ones. Backtests look better than they were.
- **Prices are not adjusted for splits and bonuses.** Of 200 stocks read over 2023 to 17 Nov 2024, 16 had an overnight move
  beyond -30% or +40%, most of them near a half, a third, a fifth or a tenth. A test that holds a stock overnight counts
  a split as a loss.
- **Sensex has a shorter history.** Groww returned no Sensex index rows for 2020 to 2022 (it has them from January
  2023) and listed no Sensex futures or options expiries for those years.
- **Some rows arrive twice** (Bank Nifty in January 2020, identical copies). One is kept and `duplicates` counts it.
- **Contracts are walked back from expiry** in 30 day steps until two steps in a row are empty. A strike that went more
  than 60 days without a trade would lose its older rows.
- Contracts that expire next year are taken from today's instrument list, because Groww refuses to list a year that
  has not begun.
- Rows with impossible prices are left out, never repaired, and counted as `bad_bars`.

## Quality flags

The flags of [DHAN_HISTORY.md](DHAN_HISTORY.md#reading-a-quality-report), plus `no_price`. Market hours are 09:15 to
15:30 IST, and for futures and options 15:40 from 3 August 2026 and 15:45 from 7 December 2026. Stocks in the closing
auction between August and December 2026 can show about 15 `missing_minutes` a day.

## Audit

Actions, **Groww audit**, checks what is stored and changes none of it (`python -m engine.audit`). NSE's end of day
files ([NSE_HISTORY.md](NSE_HISTORY.md)) are the second source: which days each share traded and its high, low, open
and volume; which Nifty and Bank Nifty contracts traded each day and their high and low; and the trading calendar.
Sensex has no second source, so it gets the calendar and the internal checks. The log holds counts, names and dates.
The full list of faults is in `audit/groww/issues.parquet` in the bucket, the totals in `audit/groww/summary.json`.

## Filling gaps

Actions, **Groww gap fill** (`python -m engine.groww_fill`), after an audit. Groww's contract list leaves out some
strikes that NSE shows as traded, so their names are built from NSE's strikes and asked for directly, with the days
the audit found no bars for. `probe` asks for 20 and writes nothing; `fill` merges the answers into the stored files
and keeps them under `raw/groww-fill/`. Nifty and Bank Nifty options only: BSE's traded contracts are not stored.

## Sensex holes

Actions, **Groww Sensex gaps** (`python -m engine.groww_sensex`). No BSE end of day file is stored, so every strike
from 3% below to 3% above where the index traded in an expiry's last 30 days is asked for by name, and index and
futures days with minutes missing are asked for again. `check` only counts; `fill` counts, fetches and counts again.
Run the clean copy afterwards.

## Clean copy for backtests

Actions, **Groww clean copy** (`python -m engine.clean`), writes `clean/`. Run it again after new downloads.

- `clean/bars/`: Nifty, Bank Nifty, Sensex, India VIX, their futures and the stocks, market hours only, in the same
  layout as `bars/`. Point `LAKE_ROOT` at `<root>/clean` to read it.
- `clean/days.parquet`: one row per series and day with the day's open, high, low, close and volume, NSE's own values
  where there are any, and the flags `missing_minutes`, `differs_from_nse`, `split_factor` and `price_jump`.

Prices are not adjusted for splits: NSE's files mark them only in older years. Leave out or handle the days with
`split_factor` or `price_jump`. Options are read from `options/` as they are.

## Running on Kaggle

`services/kaggle_jobs/groww_download.py` runs the same download as a daily Kaggle notebook, up to 11.5 hours a day.
Kaggle allows personal, non-commercial use only, and its Acceptable Use Policy (kaggle.com/aup) bans "activity
unrelated to ML data science". A market data download for your own research is a grey area under that rule.

1. Kaggle account, phone verified (needed for internet access). Keep the notebook private.
2. Add-ons, then Secrets: `HF_NAMESPACE`, `HF_BUCKET`, `HF_S3_ACCESS_KEY_ID`, `HF_S3_SECRET_ACCESS_KEY`,
   and either `GROWW_TOTP_TOKEN` with `GROWW_TOTP_SECRET`, or `GROWW_API_KEY` with `GROWW_API_SECRET`.
   Tick each one for the notebook. The TOTP pair comes from "Generate TOTP token" on Groww's API keys page.
3. Paste the file into one cell, switch Internet on, Save Version with "Save & Run All", then set it to run daily.
4. With the API key pair, approve the key after 06:00 IST, before the run starts. Groww's docs disagree on whether
   the TOTP pair also needs this (the Python SDK page says "No Expiry", the curl page says daily approval).

The ledger has one writer: do not run the download on GitHub and Kaggle at the same time.

`check` also reports `near_future`: the same count for only the contract expiring soonest each day, since far months
do not trade every minute.

`fill` asks for each month's future by name, from 95 days before its expiry, when it is not stored or starts late.

`bse` (`engine/bse_sensex.py`) downloads BSE's end of day derivatives file for each day, keeps it in `raw/bse-fo/`, and
sorts every Sensex futures contract-day by whether Groww's candles add up to BSE's traded volume. Where they do, a
missing minute had no trade. It stops if BSE refuses a request.
