# NSE end of day history

`services/engine/engine/nse_history.py`, workflow **NSE history**.

## Permission

NSE's [terms of use](https://www.nseindia.com/static/nse-terms-of-use) forbid automated collection, and showing the
data to others needs a paid licence. The owner was told and chose to run this for private research (24 Dec 2026).

- One request a second, under a name that says what it is.
- The first refusal (401, 403, repeated 429, silence) ends the run. It is not worked around.
- Data goes only into the private bucket: never into this repository, a run log, or a page other people can open.

## What is pulled

| Dataset | What | Asked for from |
|---|---|---|
| `fo` | Every index future and option of a day: prices, settlement, open interest. Stock F&O is dropped | Jun 2000 |
| `participant_oi`, `participant_vol` | Client, DII, FII, Pro | Jan 2012 |
| `equity` | Every listed security with delivery quantity | Jan 2019 |

The `equity` file keeps every security, not only the most traded 1,000: without the ones later delisted or forgotten,
a swing test looks better than it was.

## Stored

- `raw/nse/<dataset>/<year>/<day>.csv.gz`: NSE's file as received (for `fo`, its index rows).
- `nse/fo_index/year=Y/data.parquet`, `nse/participant/data.parquet`, `nse/equity/year=Y/data.parquet`.
- `nse/ledger.json`: days stored, days without a file, and each file's `Last-Modified` time.

## Rules for tests

A day's file is out only after that day's close. Use it from the next session, never the same one. `published` is the
server's last change time; for old days it can be a later re-upload, so it is not proof of when the file first
appeared. Prices in `equity` are not adjusted for splits or bonuses.

## On the site

The Data page shows admins (`ADMIN_EMAILS`) the days and date range stored for each file. No prices or positions.

## Running

From the Actions tab: `sample` first (stores nothing), then `download`. A run stops itself before GitHub's six hour
limit; run `download` again to continue or to add new days. Each run ends by rebuilding the clean tables from every
raw copy. `verify` then checks gaps, participant files' title dates and the units, and prints dates and ratios only.
A day NSE answers with another day's file (it does this for some holidays) is not stored.
