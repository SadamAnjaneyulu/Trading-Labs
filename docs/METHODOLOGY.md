# Methodology

Every number in Trading Labs comes from `services/engine`. This file states each definition exactly as the code computes it, with its source. Tests that pin each definition are in `services/engine/tests`.

## Inputs

A trade list is one `date,pnl` row per trade, P&L after commission and slippage. Comma, semicolon or tab separated; quoted numbers, thousands separators and decimal commas (in semicolon or tab files) are handled. Rows that are not a valid calendar date and a number are skipped and counted, never guessed. Trades are ordered by (date, time of day, file order).

## Daily series

For a backtest or validation, the daily series covers every day of the period tested, so quiet days at either end count as flat days. A pasted or imported trade list carries no test period, so its series runs from the first trade date to the last. A day's value is the sum of that day's trade P&L, or 0 when no trade happened. Saturdays and Sundays are dropped unless a trade happened on them (exchange calendar, 252 days a year), or kept (crypto, 365). For several lists combined on one account, P&L is multiplied by each list's contracts and summed per day over the period all lists share.

## Desk metrics

| Metric | Definition |
| --- | --- |
| Total trades | Number of rows |
| Win rate | Trades with P&L above 0, divided by all trades. Zero P&L trades count as non wins |
| Profit factor | Gross profit / absolute gross loss. Reported as infinite when there are no losing trades, and empty when there are no wins and no losses |
| Sharpe | mean(r) / std(r, ddof=1) x sqrt(days per year), where r = daily P&L / starting capital over the daily series. Empty when the standard deviation is 0 |
| Return | Net P&L / starting capital. No compounding |
| Max drawdown | Largest (peak minus equity) / peak on the trade by trade equity curve starting at capital, where the starting capital is the first peak. Also reported in account currency |
| Trades per day | Total trades / days in the daily series |

## Alpha and beta

Shown beside the desk metrics on backtests, gated tests, validations and deeper statistics (`engine/market.py`).

- Each session's strategy return is its net P&L on the starting capital, 0 without a trade. It is regressed on the instrument's close to close return over every session tested; the first session only gives the starting close.
- Beta is the slope. Alpha a year is the intercept times days per year. t uses Newey and West standard errors.
- Past 2, alpha is clear of luck at about 95 in 100 **for one try**. It does not count the other versions tested; the deflated Sharpe does that.
- The benchmark is the instrument traded, so for a single share it is that share and not the index. A strategy that only trades intraday is still compared with holding through nights.
- Not measured under 30 returns, or when the price or the results never change. Uploaded trade lists and bulk runs do not show it.
- **Average trade over time** (charts): the mean net P&L of the last 30, 50 or 100 trades with mean ± 1.96 standard errors, taking trades as independent. It needs at least twice as many trades as the window.

## India VIX against what Nifty then did

Markets > Volatility surface, Nifty 50 (`engine/implied_realized.py`).

- VIX at a day's close is compared with the realised volatility of the next 21 sessions: the root of the mean squared log close to close return, at 252 sessions a year. VIX is quoted over 30 calendar days of a 365 day year, so the two are close but not identical measures.
- Daily closes are the last 1 minute bar between 09:15 and 15:30, which can differ a little from the exchange's official close.
- "Ended inside VIX's range": the 21 session log move was no larger than VIX/100 × √(21/252).
- The range on the average gap is ± 1.96 Newey and West standard errors with 42 lags, because neighbouring windows share 20 of their 21 days. It is shown only with at least 10 separate windows.
- A window that crosses a break of more than 7 calendar days in the stored sessions is left out.
- The thirds of VIX are cut on the whole period shown. They describe it and are not a trading rule.
- Only days before a held back window are read. This is not the profit of selling options.

## Positioning

Markets > Positioning (`apps/web/src/lib/live/positioning.ts`), from the live ICICI chain of one expiry.

- Only the strikes the desk streams are counted (up to 20 each side of the price), and a contract that has been quiet for 30 seconds drops out. Levels, totals and gamma shares are about those, not the whole expiry.
- Change in open interest and the previous close are ICICI's own fields. The previous close's implied volatility uses the forward implied by the previous closes, at 15:30 on the last day of ICICI's daily closes.
- Each strike's volatility change is read on its out of the money side. Calls and puts at a strike therefore share one reading.
- Contracts up and volatility down: new selling. Up and up: new buying. Down and volatility up: sellers closing. Down and down: buyers closing. A change under 0.25 volatility points is not read.
- "Most open calls" are the three strikes at or above the forward with the most call open interest, and puts at or below it.
- Gamma share: gamma × (call + put open interest) at each strike over the same sum for the expiry. It says where hedging would be largest, not which way, because open interest does not show who is short.
- One reading has been tested: from July 2025 to March 2026 Nifty did not turn at the biggest open interest strike more often than at ordinary strikes (docs/KEY_LEVELS.md). The others have not been tested against what the index did next.

## Template backtests (AI agent)

`services/engine/engine/backtest.py` turns lake bars plus a template's rules into trades, then scores them with the desk metrics above. The research agent on the AI assistant page calls it; you can read every rule here without the code.

- Templates: opening range breakout, gap (follow or fade), moving average cross, RSI reversion. Every parameter is required; nothing is defaulted.
- Entries fill at the open of the bar after the signal bar closes (the gap template trades the session's first open). No look ahead.
- One position at a time. Market fills (entry, stop, signal exit, session end) pay the slippage you set. Targets are limit orders with no slippage, and fill only when price trades past the target (a bare touch does not count), at the target or at a better open.
- A bar that opens through the stop fills at that open. Stops and targets are checked from the entry bar.
- When one bar touches both stop and target, the rule you choose decides: stop first, target first, or skip the trade. The count of such bars is reported.
- Intraday runs close at the last bar of the session.
- P&L = points x side x point value x contracts minus the round trip cost per contract.
- Grids up to 500 combinations per run. Every combination is reported, and the DSR uses the number of combinations as the number of trials. Each agent run is saved as a search run.

### AI written code

When no template fits, the agent writes Python `strategy(bars, ex)` that returns trades, and it runs in a Vercel Sandbox: a throwaway virtual machine with numpy and pandas and no network access, stopped after 2 minutes. The code only produces trades; the engine computes every metric. The page marks these results as AI written and shows the code, because code can have silent bugs or look ahead that no check here catches. Trade days for code runs are the UTC date of the exit time.

The agent refuses to run without point value, contracts, cost, slippage, the both hit rule and capital, and asks you for any that are missing.

### Parameter grids for AI written code

Code may declare `PARAMS = {...}` as a literal dict. It then reads its values from `ex["params"]`, and `run_python_strategy` needs a `params` grid naming exactly those keys (nothing defaulted, nothing extra). The sandbox runs the code once per combination, up to 200, within the 2 minute limit. Each trade's day is the session of the last bar that opened at or before its exit time, the same session rule the templates use. Without `is_end` every combination gets the seven desk metrics with DSR trials = combinations, like `run_backtest`. With `is_end` the trades go through exactly the same validation as a template grid (`validate_code_sets` and `validate_grid` share one code path). Intrabar ambiguity is not known for code and is reported as empty. The code check runs code with PARAMS using the PARAMS values.

### Code check (check_strategy_code)

Required before `run_python_strategy`: the run is refused unless a check of the byte for byte same code (same SHA-256) passed. A check saved before the newest test below was added does not count. Four parts:

1. Static, in `services/engine/engine/codecheck.py`. The code is parsed, never run. Errors (block): a syntax error; no top level `strategy(bars, ex)` with exactly two arguments; an import outside numpy, pandas and the standard maths and date modules; a call to `open`, `exec`, `eval`, `compile`, `__import__` and similar; any dunder attribute other than `__init__` and `__post_init__`; a `PARAMS` that is not a literal dict. Warnings (do not block): `shift` by a negative number, `rolling(center=True)`, backward fills, and a statistic (mean, max, min and so on) of a whole `bars` column.
2. Smoke run: the code runs once in the sandbox on the requested window.
3. Look ahead truncation test, in `apps/web/src/lib/research/lookahead.ts`. The window's distinct sessions are cut at i/(k+1) of the way through, for i = 1..k (k = 2 unless set, 1 to 4). For each cut the code runs again on only the sessions before the cut. Every trade of the full run that exits strictly before the last bar of the cut data must appear in the cut run with the same exit time and P&L (rounded to 6 decimals), and the other way round. A single difference, or a crash on cut data, fails the check. Trades still open at the cut, or closed at the end of the data, are not compared, since they may differ for honest reasons.
4. Look ahead inside a day, which cutting between days cannot see. Every trade needs `entry_time`. After some entries and exits the later prices are turned upside down, and nothing already decided may move. At some entries the price is also made to jump and stay above the fill, then to collapse and stay below it, from the fill bar's open: a trade that wins both times had its side picked with prices not known at the fill. A trade record that holds a long and a short together can win both ways honestly and would be refused. `test_idea` runs the same test.

The test catches look ahead that changes trades in this window. Code that peeks at the future without changing any trade here, or only on other dates, can still pass; the results stay marked AI written. The check reports no P&L, so it is not an out of sample look.

## Fingerprints and reruns

Every engine result carries `fingerprint.engine` (the engine's git commit on Vercel, `local` elsewhere) and `fingerprint.data`: SHA-256 over the bars read, column by column in name order (times as nanosecond integers, numbers as 64 bit floats), with the row count and the first and last bar time. The web app adds its own commit, the SHA-256 of the code for AI written runs, and SHA-256 of the request and of the result (keys sorted at every level, the fingerprint itself left out). All of it is stored on the ledger entry with the full request.

`rerun_research_run` runs the stored request again and compares: same data hash, same builds, same code, same result hash. When the result differs it lists up to 10 paths of stored numbers that moved (numbers equal within a relative 1e-9 count as the same), never the values, so a rerun does not count as an out of sample look.

## Research checks (validate_strategy, time_of_day_profile, score_trades)

`services/engine/engine/research.py`. Used by the research agent, the REST API and the MCP server alike.

**In and out of sample.** Each combination is simulated once over the whole range, so indicators warm up on earlier data and nothing is recomputed. Trades are assigned by the session date of their exit: on or before `is_end` is in sample (IS), after it is out of sample (OOS). A position of a template or ML version still open at `is_end` is closed at that price for IS, and only what came after counts in OOS. Trade lists from AI written code in `validate_strategy` style grids carry no entry times, so there a position held across `is_end` still counts wholly in OOS (the gated tests split it correctly). Each side's seven metrics use a daily series that spans that side's first to last session, so flat days at the edges count. Nothing in the engine selects on OOS numbers.

**Deflated Sharpe in a validation.** N = the number of combinations. The spread V of the null is the standard deviation of the IS annual Sharpes across the grid, so the null best Sharpe comes from the search itself rather than an assumed number. DSR per row = PSR(SR*) with that row's IS skew, kurtosis and days.

**PBO in a validation.** CSCV (above) on a T x N matrix of IS daily P&L / capital, one row per session in the bar data (the exchange's own calendar), 16 blocks unless set, at most 5,000 splits sampled with seed 0. Skipped with fewer than 2 combinations or 32 IS sessions.

**Walk forward.** Inside the IS window only, so the OOS window stays locked. The IS sessions are cut into folds + 1 equal chunks. Fold k tests chunk k, trained on chunk k-1 (rolling) or chunks 0 to k-1 (anchored). The combination with the highest `select_by` on the training chunk is picked (ties go to the first in grid order; a combination with no trades ranks last) and its test metrics are recorded. WFE as above, with return = net P&L / capital and days = sessions. Stitched test = the seven metrics of all picked test trades together.

**Cost stress in a validation.** Every trade loses the extra cost; IS and OOS metrics again, per level.

**Monte Carlo.** On IS trades (or all trades in `score_trades` without a split). Reshuffle: the same P&L in random order, R times; reports the max drawdown percentiles and the longest losing run, plus where the actual drawdown falls among them. Net P&L does not change under a reshuffle. Bootstrap: the same number of trades drawn with replacement; reports return percentiles and the share of runs with a loss. Seed 0 unless set.

**Regimes.** For session s, w = the `lookback` close to close log returns of the sessions before s (session closes only, so the label is known before s opens). Volatility = std(w, ddof=1), cut at the 33.3 and 66.7 percentiles of the IS sessions' values into low, mid and high. Trend = up when sum(w) > 0, else down. Sessions without a full lookback get no label. Per regime: trades, win rate, profit factor, average trade, net P&L.

**Time of day profile.** Each bar's log return is ln(close / open) (`bar`, gaps left out) or ln(close / previous bar's close) (`close_to_close`, the first bar of a session carries the overnight gap). Bars are grouped by the local time of their open in `tz`, floored to `bucket_minutes` (or by ISO weekday of the session date). A session's value for a bucket is the sum of its bars' log returns there, so each bucket has one observation per session. Per bucket: n, mean and standard deviation in basis points, t = mean / (sd / sqrt n), two sided p from Student's t with n - 1 degrees of freedom, share of sessions up. q values are Benjamini Hochberg across all IS buckets; a bucket is flagged when q <= `fdr_alpha`. With `is_end`, the same statistics are computed after it, and a flagged bucket "held" when its OOS mean has the same sign. Buckets with fewer than 30 sessions are marked small. The p values assume roughly independent sessions; they are a screen, not proof.

**Out of sample lock.** `set_oos_lock` fixes, per market, symbol and timeframe, the first session of a locked window. While it stands, every run by the agent, the API or MCP must set `end` before it, whatever the resampling, so a split with `is_end` there divides only the open days. The user's own pages may still validate across the lock, with `is_end` before it; that look is logged. The locked days otherwise open only in a final exam (below), which the user starts. A later date can only be set by the user.

**A lock covers related series.** A lock on any of spot and perpetual, an index and its futures, or a second feed of the same exchange holds back the same days on all of them, and a look at the held back days of one is logged against all of them. When a split is first fixed for a series and only a related one is locked, the earlier of the two dates applies, so a lock set on a few months of a future cannot open years of spot. Moving a lock needs a reason, keeps the old date in the lock's history, and reports data from the earlier of the two dates on as contaminated.

**Deflated Sharpe in a backtest grid.** N = the combinations of the run. The spread of the null is the standard deviation of the annual Sharpe across the grid, and never below 0.5.

**Search size.** Every backtest, validation and code run reports the combinations already tested on its market and symbol, on every bar size (backtests, validations, code runs, ML runs, tested ideas, bulk runs, and each slot of a time profile; code checks, reruns and carrying on with the same gated test are not trials). Series that move on the same prices count together: spot and perpetual of a pair, an index and its futures, and a second feed of the same exchange (Breeze). Different indices or coins are counted apart. The deflated Sharpe of a validation counts every earlier combination too: N = earlier combinations + this run's. Only the app can leave the earlier ones out (`count_prior_trials` false); the agent, API and MCP cannot. A plain backtest table counts its own grid only. Every deflated Sharpe assumes an annual Sharpe spread of at least 0.5 across tries, so a grid of near copies cannot make the earlier tries stop counting. The prior count used is stored on the run, so a rerun uses the same N. A bulk run always counts itself, every earlier bulk run and every other try on its instruments. A version picked from a bulk run counts every try on its instrument plus the rest of that run.

**What the agent may read.** Each chat starts fresh. The app, not the prompt, refuses the agent a stored run, job, trade list, rerun, gated test or checked code from another chat, and leaves out the saved results of a strategy the user has not named in the chat. A result opens when this chat made it, or when the user writes its id, which the button under the refusal does. The permission ends when the chat forgets that message, after two more tests. Lists of runs show names and sizes, never results. The API and MCP server have no chats, so this does not apply to them.

**Out of sample contamination.** The web app logs each OOS window looked at (series, first and last day). A later look at an overlapping window on the same series (at any resampled bar size; a separately stored timeframe counts as its own series) reports how many looks came before and labels the window contaminated. Pasted trade lists are not tracked.

## Gated tests (run_checks)

One version of a stored template backtest, validation or bulk run goes through these in order and stops at the first fail.
Steps 1 to 5 read only sessions up to `is_end`.

1. **Backtest**: return above 0 and profit factor above 1.
2. **Look ahead**: rerun with the data cut at one third and two thirds. Trades that closed before the cut must be identical.
3. **Overfitting**: the user's gate limits for deflated Sharpe, probability of backtest overfitting (grids only), share of
   profit from the 5 best trades, and the null percentile (this version's Sharpe against the best of the grid in
   block bootstrap resamples with no edge). A gate without a limit is skipped.
4. **Walk forward**: 5 rolling folds picking by Sharpe, efficiency against the user's limit. For a grid this judges
   picking from the grid, not the one version. No ratio because training lost money counts as a fail.
5. **Costs doubled**: commission, exchange fee and slippage times 2, judged by the rule of step 1.
6. **Final exam**: never runs by itself. The run stops as "Ready for the final exam" and the user chooses one on the run
   page. See "The final exam" below.

**Carrying on after a fail.** The user may go past a failed step (`go_past`). It stays marked failed and the run can never
read as passed. A final exam after a failed or unmeasured step is allowed, and the page says that a pass would not change
the fail.

Every metric, deflated Sharpe, probability of overfitting and regimes (20 sessions of history, in sample terciles) are
reported whether or not a step fails. The trial count is this grid plus earlier combinations tested on the same series;
with fewer than two Sharpe values the spread across trials is assumed to be 0.5.

## The final exam

An exam is fair only on days that did not shape the idea. The site keeps one list of who has seen which days, and offers
what is left.

**Who can start it.** The signed in user, with a second press to confirm, on the run page. The agent, API and MCP have no
tool for it. The rule, its settings, the costs and the days are fixed before any result, and nothing is shown until the result,
the used days and the exam's record are saved together. A failure before that uses no days.

**Unseen days** (on the idea's own instrument). A day is seen when a stored run, an earlier final exam or a study outside
the site read it and showed anything measured on it. A study that only carried a day's prices into a later day's forecast,
and reported nothing on it, leaves it unseen (the forecast retest and 18 Nov 2024 to 9 Jul 2025). For an idea on NIFTY, Bank Nifty or Sensex, a run of the same kind of rule on another of the three counts
too, because they move together; when one of the two rules is code, the site cannot tell, so it counts them until the user
says they are different, and keeps those words on the result. Deleted runs and runs with a wrong rule still count. A whole
unseen stretch is used at once, by one idea. Stretches under 30 trading days are not offered. Studies outside the site are
listed in `apps/web/src/lib/research/studies.ts` with their dates; a new study adds its line there.

**New days** (after the idea is frozen). The exam is the first 63, 126, 252 or 378 trading days (3, 6, 12 or 18 months of a
252 day year) stored after the day it was frozen. Any number of ideas may wait for the same days, because none of them
could be shaped by days that had not happened. It opens only when all of them are stored.

**50 stocks nobody has opened** (`engine/stock_exam.py`, `lib/research/stockExam.ts`). The frozen rule trades 50 NSE shares from
18 Nov 2024 to the last day they are all stored, through the bulk workflow.

- *One exam for each kind of rule.* On days before 18 Nov 2024 the daily results of two separate groups of 50 stocks matched
  0.54 to 0.73 for the same rule, 0.61 for a changed version and 0.12 to 0.42 for a different kind. New stocks are a new
  exam for a new kind of rule only. The kind is the template.
- *The draw.* 50 names, every set equally likely, stored with the rule before anything runs. They come from the 1,000 most
  traded of 2023, the last full year before the exam's days, less every share a run, study or earlier exam has shown over
  these days. Opening the all stocks test's held back days opens them all.
- *Names after the first one that is not stored are left out.* The download took names A to Z and stopped, then added only
  the most traded of 2026. A later name is stored because it did well since, which is hindsight. On 24 Dec 2026 that leaves
  650 of the 1,000.
- *Who cannot sit it.* Rules in code, rules built outside India, stops or targets in points, and rules that hold overnight:
  stored stock prices are not adjusted for splits, and 16 of 200 stocks had a jump the size of a split or bonus in 2023 and
  2024. A split still distorts averages and gaps for a rule that closes the same day, on a few stock days in tens of
  thousands.
- *Costs.* 0.053% charges and 0.01% slippage a fill, as in the all stocks test.
- *The result.* A day is the average of the group and the pass mark is the one below, so stocks that move together count
  once. On made-up groups that share most of a day's luck, over 519 days, a true Sharpe of 0, 1, 2 and 3 passed 5, 42, 89
  and 100% of the time. Drawdown is read at each day's close.
- *What it means.* A pass says the idea works on stocks. It is not a pass on the idea's own instrument, fills no gate, and a
  fail does not finish the rule there. If the same kind of rule was shown on an index over these days the page says so.
- Delisted companies are not stored, so results are flattered.

**Days already seen.** When no unseen stretch is left the user may still look. A pass there is marked contaminated and
proves nothing; a fail is still a fail.

**Pass mark.** Return above 0, profit factor above 1, and luck does this well at most 5% of the time. Luck: the exam's
daily results, less their own average, are drawn again 5,000 times in blocks of days, and the share of draws with a Sharpe
at least as high is compared with 5%. Days are counted, not trades. On made-up prices, ideas with no edge passed 2 to 8.5%
of the time; over 160 days a true Sharpe of 2 passes about 48% and of 3 about 77%. So a fail does not prove there is no edge.

**One result, kept.** The exam is stored as a run of its own and adds no try. A rule that failed an exam gets no second one,
whatever the costs or size; a changed rule is a new idea and starts at step 1. Positions open at the start count only from
the price they were marked at the day before. Nothing after the exam's last day is read. A clean pass with all of steps 1 to 5
passed fills the strategy's out of sample gate; a fail fails it.

**One split for the three indices.** NIFTY, Bank Nifty and Sensex use the earliest of their three split dates. Runs made
before 24 Dec 2026 keep their results.

The Seen days page lists, per instrument, the unseen stretches and who saw the rest.

**Exchange fee.** A backtest on `coinbase` that gives no `fee_pct` is charged 0.10% on each fill: Coinbase Advanced's
lowest spot tier taker fee for India and other international markets, effective 16 Sep 2026, as reported by CryptoDaily
(read 26 Dec 2026). Coinbase's own fee page could not be read when this was written; the US rate is 0.90%. Save the
instrument with your own account's rate if it differs. Code run with
run_python_strategy pays `fee_pct` only if the code subtracts it, as every worked example does.

## Two checks for the daily edge search (engine.robustness)

Not yet part of the gated tests on the site. Both read sessions up to the split only, and "makes money" means net
P&L above 0 after costs and slippage.

- **Nearby settings.** Every number the rule uses is moved one step down and one step up, one at a time. In a searched
  grid a step is the next listed value; for a version tested alone it is a tenth of the value (whole numbers at least
  1, a clock time one bar). Every neighbour must make money.
- **Other indices.** The same rule, unchanged, on each other index, with that index's own costs. Every one must make
  money. Stops and targets given in points are not scaled to the index level, and the result says so.

A check that could not be measured is not a pass.

## Edge research or a strategy test

The agent first decides which one a message asks for:

- **Edge research** asks how a market behaves ("NIFTY, 9:15 to 3:30, every 5 minutes, past 3 years: the average return").
  It needs an instrument and what to measure. There is no entry or exit, so none is asked for. For a study by time of day
  the desk fills in the time zone, the exchange hours, open to close returns and a false discovery rate of 0.05. When the
  instrument has held back days, the study stops before them and says so.
- **A strategy test** needs an instrument, a bar size, an entry and an exit. When one is missing or can mean two things the
  agent asks for all of it in one message. test_idea refuses to run for the agent until both the entry and the exit are
  given, and the result repeats them as they were understood.

Capital, costs and the split are never asked for.

## Band fade (template band_fade)

Bands of `mult` standard deviations around the simple average of the `length` bars before the current one, so nothing from the current or a later bar sets them. A resting order waits at each band: short when price trades above the upper one, long below the lower one, filled at the band, or at the open when the bar opens past it. A stop in points or percent is measured from the band. `target_type mid` is the average as it stood at entry. On the bar that filled, a target counts only if the bar closed beyond it, because it may have been reached before the fill; a stop on that bar counts. No order is left in when the bar opens past the stop, and a bar through both bands is skipped.

## What followed a condition (study_condition)

Edge research on any condition you can put in words, such as "the day opens more than 1% up" or "a bar three times the
usual size closes at its high". The agent writes `condition(bars)`, one True or False per bar.

- **Look ahead.** At up to 30 bars, most of them bars where the condition held, the sandbox runs the code again with the later
  bars removed, then far higher, then far lower. Any earlier answer that changes means it read later bars, and the study
  is refused. The bar file is removed before the code runs, here and in every other code sandbox. Like the strategy code check, this catches common look ahead, not every bug.
- **The move.** From the next bar's open to the close 1, 3, 6 and 12 bars later (1, 5, 10 and 20 on daily bars), or the
  horizons you name. Within a day a move never crosses into the next session, and "to the close" is added.
- **Normal.** The same move from every bar at the same time into the session, so a time of day pattern is not read as the
  effect of the condition. Times whose windows overlap are counted once.
- **Luck.** A t statistic on one number a session, with a two sided p value multiplied by every try on the instrument so
  far, this study's horizons included (Bonferroni, which is strict when tries are alike).
- **A lead** needs that p under 5% and both halves of the days pointing the same way. A lead is something to test with
  test_idea. It has no entry, exit or costs, so it is never a strategy by itself; the result shows what one buy and sell
  would cost for scale.
- **Held back days** are not read. The newest 30% are cut off before the code sees anything, and the first study of an
  instrument fixes that split, as test_idea does.

## One idea, start to finish (test_idea)

Takes an instrument, a bar size and a rule (a template with one value per parameter, or Python code), then:

1. **Data**: finds the stored series and builds the asked bar size from the largest stored size that fits. Indian series
   use 09:15 to 15:30. Limits: the newest 500,000 bars for a template and 200,000 for code.
2. **Split**: unless the user gave one, the oldest 70% of sessions build the idea and the newest 30% are held back. The
   split uses dates and bar counts only, never prices. The first idea locks it for the instrument, on every bar size, so
   later ideas cannot move it.
3. **Settings**: each one comes from the request, else the saved instrument, else a published cost, else a default, and
   the result names the source. Defaults: one contract, slippage 0.01% of price per fill, capital equal to the value of
   the position (so a return is the move without leverage), the stop first when one bar touches both. An exit the idea
   did not mention is none, and is marked as not in the request. With nothing said about holding, an opening range or
   gap trade closes at the end of its session, and a moving average or RSI trade is held until its own exit signal.
   **What you typed wins.** Where your words plainly name a side (long only, short only, both), whether a trade may be
   held overnight, or a stop or target with its unit, the settings must say the same. A side or holding rule the model
   leaves out is taken from your words; one it gets wrong, or a stop or target that differs, refuses the run before any
   data is read. The check reads common phrasings only. A rule worded another way is not checked, so read the settings
   on the result card.
   **Options.** No tool prices or backtests them. When your latest request names an option trade (a straddle, a CE or
   PE, a strike), the agent's test tools refuse to run it, and you can ask for the same rule "on the index" instead. A
   test on NIFTY, Bank Nifty or Sensex uses the index itself, which cannot be traded: the card says so.
4. **Indian share and index charges** (read 22 Dec 2026, percent of value per fill, used when no fixed cost is known):
   delivery 0.111, intraday 0.053, index 0.03. These are averages of the buy and the sell side.
5. **Tests**: tests 1 to 5 above, with every earlier try on the instrument in the deflated Sharpe.
6. **One at a time per instrument**: tests on the same instrument wait for each other (up to 90 seconds, then the second
   is refused and nothing runs), so chats working side by side never count the same earlier tries or set two splits.

**What the model remembers.** Each chat is its own memory: the model never gets another chat. Inside a chat it gets the
newest test, the words that led to it and what was said since; once a later idea is tested, older results are not sent
again. So the first message about a second idea in the same chat still reaches the model next to the previous result: a
new chat is the clean start. The desk itself remembers every try, because the count is what makes the pass mark stricter.

**Code** gets the in sample bars only. Later bars are sent only in its final exam, and only up to the exam's last day. Two extra
checks apply, because code works out its own profit:

- **Costs**: rerun with a higher cost, slippage and fee. If the total does not fall by what the trades should pay, the run
  is refused and nothing is recorded.
- **Look ahead**: besides the two cuts, up to 10 entries spread over the test. For each, every price after that entry bar
  is replaced by c^3 / p^2 (c is the last close, so each later move is turned around and doubled) and volume is doubled.
  Entries up to that bar, and the profit of trades closed before it, must not change. This catches use of the same day's
  close, the next day, or an average of the whole test. The same runs also change the entry bar after its open: code that
  picks entries with that bar's own high, low, close or volume is sent back with no result. So a stop, limit or closing
  order is tested as a fill at the next open. The later prices are changed again after up to 10 exits: a trade closed by
  then must keep its exit and its profit, so an exit chosen with later bars fails too. An exit filled at a bar's open but
  chosen with that same bar's close is not caught. Last, at those entries the price jumps, then collapses, from the
  fill bar's open: a side picked with later prices leaves the entry times alone, but the trade then wins both times, and
  the run is refused. `check_strategy_code` runs the cuts and this same test.
  A language model may know how a market moved in the past, which no rerun can show.

### Editing and deleting a stored test

Edit starts from a stored run and always makes a new one, which names the run it came from and what changed.

- **One value for each rule** goes through test_idea: every gated test in order, one new try.
- **Several values** are a search: every combination (up to 500, or 200 for AI written code) on the in sample days only.
  All are shown and none is picked. Each counts as a try, the ones that trade exactly like another included. One version
  then goes through tests 1 to 5, and the held back days wait for its final exam.
- The start date, the split and the costs stay those of the first run unless they are changed. Another instrument
  brings its own costs and split.

Delete takes a run out of the lists and can be undone. The run still counts as a try and as a look at the held back days,
because that is what it was.

## Deeper statistics (get_run_trades, series_stats)

The seven desk metrics stay the headline. The deeper statistics sit under them and never rank or gate a result.

One combination (`get_run_trades`), on a daily series from the first trade day to the last (flat days as 0, daily return = P&L / capital), which can be shorter than the tested period the desk Sharpe uses:

- **Sortino**: mean daily return over the root mean square of the negative days (target 0), times the square root of days per year.
- **Skew and excess kurtosis**: of the daily returns and of the trade P&Ls. Negative skew means rare large losses; excess kurtosis above 0 means fatter tails than a normal distribution.
- **Kelly, win/loss**: W minus (1 minus W) over R, with W the win rate and R the mean win over the mean loss: the fraction of capital to risk per trade on a fixed odds bet.
- **Kelly, continuous**: mean over variance of daily returns: the multiple of the current size that maximises log growth if the past distribution held. Both are full Kelly on past data, an upper bound and not a size.
- **Alpha, beta and correlation**: as under Alpha and beta above.

A market (`series_stats`), on log prices of each bar or each session's last close (the user picks):

- **Hurst exponent**: slope of the log standard deviation of lagged differences against the log lag, lags 2 to `max_lag`. 0.5 is a random walk, below mean reverting, above trending.
- **Variance ratio** (Lo and MacKinlay 1988): variance of overlapping q period returns over q times the one period variance, with the heteroskedasticity robust z statistic and a two sided p value. Each lag is its own test; the p values are not corrected for testing several lags.
- **Half life**: regression of the one step change in log price on its last level; half life = minus ln 2 over ln(1 + slope) when the slope is between minus 1 and 0. The slope's t statistic is a Dickey Fuller statistic: about minus 2.86 is the 5% level with a constant, not minus 1.96.

These tests describe the history of a market, so `series_stats` obeys the out of sample lock like any discovery run.

Two markets (`compare_series`): log returns of the bars both have, taken inside each session (close to close for daily bars). Pearson correlation and the beta of the first on the second; correlation at each lag from minus to plus `max_lag`, where a positive lag means the second moved first, with p values multiplied by the number of lags looked at (Bonferroni) and both halves of the period shown. An index against one of its own shares is partly correlated by construction, and an index can seem to lag only because its shares did not all trade in the same instant. It is a study: no costs, trades or gates.

## Selection bias

**Probabilistic Sharpe Ratio** (Bailey and Lopez de Prado, 2012). With SR the per day Sharpe, T days, skew g3 and non excess kurtosis g4 of daily returns (population moments):

PSR(SR*) = Phi( (SR - SR*) sqrt(T - 1) / sqrt(1 - g3 SR + (g4 - 1)/4 SR^2) )

**Deflated Sharpe Ratio** (Bailey and Lopez de Prado, 2014). SR* is the expected best Sharpe of N independent tries of pure noise:

SR* = sqrt(V) [ (1 - gamma) Phi^-1(1 - 1/N) + gamma Phi^-1(1 - 1/(N e)) ], gamma = 0.5772...

V is the variance of the Sharpe across the N tries, entered as an annual standard deviation and converted to per day by dividing by sqrt(days per year). DSR = PSR(SR*). N must be the true number of combinations searched.

**Probability of Backtest Overfitting** (Bailey, Borwein, Lopez de Prado and Zhu, 2017), by combinatorially symmetric cross validation. A T x N matrix (one column per combination) is cut into S equal blocks. For each choice of S/2 blocks as in sample, the combination with the best in sample Sharpe is ranked out of sample among all N (rank 1 worst, ties share the average rank). omega = rank / (N + 1), logit = ln(omega / (1 - omega)). PBO is the share of splits with logit <= 0. When C(S, S/2) is above 5,000, 5,000 splits are sampled without replacement.

**White's Reality Check** (White, 2000) with the stationary bootstrap (Politis and Romano, 1994). Statistic V = max over combinations of sqrt(T) x mean. Each column is demeaned so every combination has zero expected return, whole rows are resampled in blocks of geometric length with the chosen mean, and V* = max sqrt(T) x mean of the resample. p = (1 + count(V* >= V)) / (B + 1). The same resamples give the distribution of the best Sharpe under noise, reported at the 50th, 95th and 99th percentiles.

**Walk forward efficiency** (Pardo). Each fold's in sample and out of sample returns are annualised linearly by days x the days in a year (252, or 365 for crypto); WFE = mean annualised out of sample / mean annualised in sample. Empty when the in sample mean is not positive.

**Cost stress.** The desk metrics again after subtracting a fixed extra cost from every trade.

## Funded lab

Each simulated evaluation starts at the account size and draws days from the daily series with replacement: single days, or blocks of consecutive days (circular). On each drawn day, in order:

1. Daily loss limit: if the day loses at least the limit, either the evaluation fails, or the day's loss is capped at the limit, as you choose.
2. Drawdown: if the balance is at or below the threshold, the evaluation fails. The threshold starts at size minus max drawdown.
3. End of day trailing (if chosen): when the balance makes a new high, the threshold moves to the new high minus max drawdown, never above the optional lock balance, and never down.
4. Pass: balance at or above size plus target, and at least the minimum number of drawn days that had trades.
5. Timeout: after the maximum number of days without a pass (1,000 when left empty, and flagged).

Reported: pass rate with a Wilson 95% interval (simulation error only), share failed by drawdown, by daily limit, and timed out, median days to pass.

Evaluations per funded account = 1 / pass rate (geometric number of attempts). Cost per funded account = evaluations x evaluation fee + activation fee. Expected trading days to the next funded account = average days per attempt / pass rate, by Wald's identity. Its median is taken from simulated chains of attempts and shown only when at least 200 chains complete.

### Intraday drawdown and open loss checks

When the drawdown type is intraday, or the open loss check is on, every trade list needs MAE and MFE per trade (worst and best open P&L, in money, MAE at or below 0 and MFE at or above 0). Days are then drawn with all their trades, and each trade is replayed in time order:

1. With the excursion order set to worst (the default), the open high (balance + MFE) raises the intraday trailing threshold first, then the open low (balance + MAE) is tested against it. With best, the low is tested first. Worst is the conservative choice when the order inside a trade is unknown.
2. The daily loss limit is tested on the open low against the balance at the start of the day. In cap mode the day stops at start minus the limit; in fail mode the account fails.
3. The trade closes; the closing balance is tested again.

Overlap between trades is not known from a trade list, so open losses of trades held at the same time are not added together. With MAE = min(0, pnl), MFE = max(0, pnl) and one trade a day, results match the day level path exactly (checked seed for seed in the audit).

### Consistency rule

A pass (or a payout) needs the best single day to be at most the chosen percent of the total profit since the window started (the start of the evaluation, or the last payout), and that profit must be above zero.

### Funded phase (payouts)

Each funded account starts at the account size with the funded rules (any rule left empty copies the evaluation) and runs for the horizon. On each day after the day's trading, a payout is made when all of these hold: enough days with trades since funding or the last payout, the consistency rule holds, the payout count is below the maximum, and the withdrawable amount is at least the minimum payout.

Withdrawable = balance - max(size + buffer, drawdown threshold + 0.01), capped at the maximum payout. The threshold is not lowered after a payout, so a payout never leaves the balance at or below it. The trader receives the payout times the profit split.

Reported: chance of at least one payout (Wilson 95% interval), mean payouts, mean, median and 90th percentile of the trader's total, days to the first payout, share breached, share closed after the last payout, share still alive at the horizon, and net per funded account = mean trader total - cost per funded account.

Not modelled: monthly recurring fees, firm specific threshold resets after a payout, scaling plans.

## Gates

A strategy passes only when every gate you set has evidence that clears it. A gate with no threshold is off. Missing evidence counts as untested, never as a pass. A contaminated out of sample period and an edge that disappears under cost stress always count as failures.
