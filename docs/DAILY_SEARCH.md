# The daily edge search

`engine.search` runs a list of rules on stored index bars, each alone and under market conditions, keeps every
result, and writes a report. It places no orders, reads no live data and never trades a held back day.

## What the list holds

`services/engine/searches/daily.json`: **8,100,405 settings** = 45,765 rules x 177 conditions. The rules run on
Nifty, Bank Nifty and Sensex, on 1, 3, 5, 15 and 30 minute bars (3,051 rules for each index and bar size). All are
intraday.

| Rule | What varies | Rules per index and bar size |
|---|---|---|
| Opening range breakout, stop at the range | range 1 to 12 bars, direction, 6 targets | 216 |
| Opening range breakout, percent stop | range, direction, 6 stops, 5 targets | 1,080 |
| Gap | 8 gap sizes, follow or fade, direction, 4 stops, 4 targets | 768 |
| Time of day | 24 entry times, 9 holding periods, long or short | 432 |
| RSI reversion | 5 periods, 4 lower and 4 upper levels, 2 stops, direction | 480 |
| Moving average cross | 5 fast, 5 slow, direction | 75 |

Each rule runs with no condition, with one, and with two at once (1 + 19 + 157 = 177).

| Condition | States | A trade counts if entered |
|---|---|---|
| Gap at today's open | up over 0.25%, down over 0.25%, between | after the first bar opens |
| Today's open against yesterday | above its high, below its low, inside | after the first bar opens |
| Yesterday's range | narrowest or widest third of the last 20 days | any time |
| Yesterday's direction | closed above or below its open | any time |
| India VIX at yesterday's close | low, middle or high third of the last 250 days | any time |
| Volatility | last 5 days' range under or over the 20 day average | any time |
| Yesterday against the other index | stronger or weaker (Bank Nifty for Nifty, Nifty for the others) | any time |
| First 15 minutes | up or down | from 9:30 |

A condition only drops trades. It does not move an entry, so a rule whose entry comes before the condition is known
simply has no trade that day. A day without enough history for a condition is in none of its states.

Some settings make the same trades: a hold long enough to reach the close is the same as a longer one. Each still
counts as a try, which only makes the bar stricter.

## How a setting passes

In this order, on sessions up to 17 November 2024:

1. It makes money after costs (return above 0 and profit factor above 1).
2. Its deflated Sharpe is at least 0.95, counting every setting ever tried, plus 14 tried before the search existed
   (4 on the site's record and 10 opening range rules in the volatility study).
3. It passes the look ahead, overfitting, walk forward and cost stress checks the site uses.
4. The settings one step either side also make money, under the same conditions.
5. The same rule and conditions, unchanged, make money on the other two indices.

**How wide luck is assumed to be.** The deflated Sharpe needs the spread of Sharpe across tries. The plan says
`"spread": "noise"`: the spread luck alone gives over that many days, never under 0.5. This was chosen over the
site's way (`"spread": "all"`, the spread of every result). With millions of results, many losing steadily to costs,
that spread is wide: on made up data with no edge it asked for a Sharpe above 8.5, when the best luck reached was
2.6. A setting then needs a Sharpe of about 3.4 on Nifty and Bank Nifty and about 5.1 on Sensex, which has less
history. Results are kept either way, so changing this only needs a new report.

Costs are the site's defaults and are written in the plan file. Slippage of 0.1 points on Nifty and Sensex is the
site's assumption and is optimistic.

On 1 minute bars the grids are run in groups of at most 200, the most the site's checks can hold at once, so the
overfitting check there compares a setting with fewer others.

## Setting it up on Kaggle

1. Make a Kaggle account and verify your phone number, which turns on Internet for notebooks.
2. Make a new notebook, set it to **Private**, and turn **Internet** on.
3. Add four secrets under Add-ons, Secrets: `HF_NAMESPACE`, `HF_BUCKET`, `HF_S3_ACCESS_KEY_ID`,
   `HF_S3_SECRET_ACCESS_KEY`.
4. Paste `services/kaggle_jobs/daily_search.py` into one cell.
5. Run it once by hand and read the report at the bottom. Then schedule it daily.

A run only does the settings it has not run before. If the stored bars, the hours, the costs, the conditions'
days or the engine code that fills and scores trades change, it runs them again, and they are not counted as new
tries. A change to the checks' code checks the survivors again. Checks on survivors that do not fit in one
day's run are shown as not checked yet and done on a later run.

## Where the report goes

The run prints it, and saves it in your bucket at `lake/search/daily/report-YYYY-MM-DD.md`. Beside it,
`settings-YYYY-MM-DD.parquet` has every setting with its condition, trades, win rate, profit factor, Sharpe,
return, max drawdown, trades a day, and the step it failed at.

## Not done yet

- It has not run on stored market data or on Kaggle.
- The site does not show the report, and these tries are not added to the site's own try count.
- AI proposed settings come later.
- Held back days are opened only by you, on the site.
