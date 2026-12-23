# The daily edge search

`engine.search` runs a list of rules on stored index bars, keeps every result, and writes a report.
It places no orders, reads no live data and never trades a held back day.

## What the first list holds

`services/engine/searches/daily.json`: 18,306 settings. 3,051 on each of Nifty, Bank Nifty and Sensex, on 5 and
15 minute bars. All are intraday.

| Rule | What varies | Settings per index and bar size |
|---|---|---|
| Opening range breakout, stop at the range | range 1 to 12 bars, direction, 6 targets | 216 |
| Opening range breakout, percent stop | range, direction, 6 stops, 5 targets | 1,080 |
| Gap | 8 gap sizes, follow or fade, direction, 4 stops, 4 targets | 768 |
| Time of day | 24 entry times, 9 holding periods, long or short | 432 |
| RSI reversion | 5 periods, 4 lower and 4 upper levels, 2 stops, direction | 480 |
| Moving average cross | 5 fast, 5 slow, direction | 75 |

Some settings make the same trades: a hold long enough to reach the close is the same as a longer one. Each still
counts as a try, which only makes the bar stricter.

## How a setting passes

In this order, on sessions up to 17 November 2024:

1. It makes money after costs (return above 0 and profit factor above 1).
2. Its deflated Sharpe is at least 0.95, counting every setting ever tried, plus 14 tried before the search existed
   (4 on the site's record and 10 opening range rules in the volatility study).
3. It passes the look ahead, overfitting, walk forward and cost stress checks the site uses.
4. The settings one step either side also make money.
5. The same rule, unchanged, makes money on the other two indices.

Costs are the site's defaults and are written in the plan file. Slippage of 0.1 points on Nifty and Sensex is the
site's assumption and is optimistic.

## Setting it up on Kaggle

1. Make a Kaggle account and verify your phone number, which turns on Internet for notebooks.
2. Make a new notebook, set it to **Private**, and turn **Internet** on.
3. Add four secrets under Add-ons, Secrets: `HF_NAMESPACE`, `HF_BUCKET`, `HF_S3_ACCESS_KEY_ID`,
   `HF_S3_SECRET_ACCESS_KEY`.
4. Paste `services/kaggle_jobs/daily_search.py` into one cell.
5. Run it once by hand and read the report at the bottom. Then schedule it daily.

A run only does the settings it has not run before. If the stored bars, the hours or the costs change, it runs
them again, and they are not counted as new tries.

## Where the report goes

The run prints it, and saves it in your bucket at `lake/search/daily/report-YYYY-MM-DD.md`. Beside it,
`settings-YYYY-MM-DD.csv` has every setting with its trades, win rate, profit factor, Sharpe, return, max drawdown,
trades a day, and the step it failed at.

## Not done yet

- The site does not show the report, and these tries are not added to the site's own try count.
- The list is fixed. New rule types and AI proposed settings come later.
- Held back days are opened only by you, on the site.
