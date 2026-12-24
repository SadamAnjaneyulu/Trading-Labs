# US index futures data

Minute bars of ES (S&P 500), NQ (Nasdaq-100) and YM (Dow), with RTY on request, in the lake under `cme` and
`cbot`. Code: `services/engine/engine/us_futures.py`. Workflow: **US futures history**.

Status: tested on simulated vendor replies only. No key exists yet and nothing has been downloaded.

## What gets stored

| Lake series | Prices | Use it for |
|---|---|---|
| `cme/ES`, `cme/NQ`, `cbot/YM` | Stitched, older contracts shifted by the roll gaps | Backtests: profit and loss in points has no jump at a roll |
| `cme/ES_RAW`, `cme/NQ_RAW`, `cbot/YM_RAW` | As traded, the front contract | Levels, percentages, comparing with a broker chart |

Micros (MES, MNQ, MYM) track the same prices, so they are not stored twice. Run the test on `ES` and set the
micro's point value and cost.

## Rules

- **Bars:** 1 minute. `ts` is the bar's open time in UTC. A minute with no trade has no bar.
- **Hours:** the full Globex day. No regular-hours filter is applied to the stored data.
- **Session date:** Chicago time, and bars from 17:00 belong to the next date (Sunday evening is Monday).
  Daylight saving is handled by the time zone, not by a fixed offset.
- **Roll:** a session uses the contract that traded the most in the session before. It never goes back, and only
  changes at a session boundary. The first stored session only sets the volume and is dropped.
- **Shift:** at a roll, older prices move by (new minus old) close at the last minute both traded before it.
- **Part days:** the first and last calendar day of a download are left out.

Two limits of the stitched series: percentage rules are slightly off on old data (use `_RAW` to check), and a
trade held across a roll is not charged for rolling.

Every build saves `raw/us_futures/<ROOT>_build.json` in the bucket: the roll calendar, forced rolls, sessions
under 600 minutes and weekdays with no session. Holidays show up in the last two; check them against the
exchange calendar before trusting a period.

## Sources

| | Databento | Massive (free plan) |
|---|---|---|
| History | From June 2010 | Last 2 years |
| Cost | $125 credit once, lasts 6 months | $0 |
| Card | Debit or credit card needed to sign up; charged past the credit | None |
| Use | Internal only, no redistribution | Personal only, no redistribution, **no machine-learning training**, delete if the account ends, subscriber certifies CME non-professional terms |

Where both have a minute, Databento's is used. Vendor files are kept under `raw/us_futures/`, so `build` costs
nothing.

Terms checked 24 December 2026. Because neither licence allows showing the data to others, the site lets only
`ADMIN_EMAILS` read `cme`, `cbot` and the other US futures markets.

Cash indices (SPX, NDX, DJI) are not stored: only Nasdaq-100 is free by the minute, and only from 2023.

## Running it

1. Make an API key at [Databento](https://databento.com) or [Massive](https://massive.com).
2. Add it under the repository's **Settings > Secrets and variables > Actions** as `DATABENTO_API_KEY` or
   `MASSIVE_API_KEY`.
3. Run **US futures history** with `plan`. For Databento it prints the dollar quote and spends nothing.
4. Run it with `download`.

`max_cost` (default $100) caps all Databento spending this downloader has recorded. It cannot see credit used
elsewhere in the same account. A request is counted before it is made, so a failed one is counted too.

To add new days, run `download` again with the same `start`: only missing dates are fetched. An earlier start
buys the older dates too.

## Costs and point values

Set in `apps/web/src/lib/baseCosts.ts`: ES $50, NQ $20, YM $5, RTY $50 per point, $5.14 a round trip; MES $5,
MNQ $2, MYM $0.50, M2K $5 per point, $1.88. Slippage is assumed at 2 ticks per fill. Prop firms charge their own
commissions, so change these to the firm's before judging a pass probability.

## Overfitting guard

`ES`, `ES_RAW` and `MES` count as one instrument for held-back days and tries (same for NQ, YM, RTY), and the
four indices share one split, because testing one shows what the others did.
