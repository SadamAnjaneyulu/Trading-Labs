# Bulk backtests on GitHub Actions

For searches too big for one backtest call: many ideas, or grids of thousands of combinations. The work runs on GitHub's runners, in parallel, inside the free minutes, and the results come back to Trading Labs.

## What happens in a run

1. **Plan.** Counts every combination, estimates runner minutes and splits the work into up to 20 shards. It refuses the run when the estimate is above your `max_minutes`.
2. **Shards (in parallel).** Each shard runs its share of the combinations on **in sample bars only** (every session after `is_end` is dropped first), with the same simulator as a normal backtest: same fills, slippage, costs, sessions and intrabar rule. A trade still open at `is_end` closes at the last in sample bar.
3. **Combine.** Every combination gets the seven metrics and a deflated Sharpe whose trial count is every combination in the run, plus every combination of your earlier bulk runs, plus everything else already tried on the instruments it searches (ideas, backtests, validations, code and ML runs, time slots).
4. **Kill gates.** Your gates (for example `profit_factor >= 1.3` and `total_trades >= 100`, combined with `all` or `any`) drop combinations on their in sample metrics. Nothing here ranks or picks a best.
5. **More checks, still in sample.** For each idea with survivors, PBO and the optional walk forward run over **every** version of that idea, not just the survivors, because the survivors were picked on the same window. They are skipped for an idea with more than 2,000 versions. Cost stress, Monte Carlo and regimes run on the survivors.
6. **One version goes on.** You pick a version by its number, on the run's page or in chat, and it goes through tests 1 to 5 (`run_checks`). The days after `is_end` wait for the final exam you start on the run page.

**The days after `is_end` are never read by a bulk run.** Until 22 Dec 2026 the survivors, up to 2,000 of them, were shown on those days, which would have used them up as a test. No bulk run had been started by then.

When the picked version comes from a grid of up to 500 versions that fits one run, the gated tests run the whole grid again, so PBO and the null percentile cover it. A larger grid cannot be run again there: the version is tested alone, every version still counts as a try with the Sharpe spread of the search, and PBO and the null percentile are reported as not measured. The final exam says so before you start it.

Gate values use the same units as the tables: `win_rate`, `return_pct` and `max_drawdown_pct` are percentages.

## How you run it

Ask the agent, for example:

> Bulk test MA cross on MNQ 5m, fast 2 to 40, slow 20 to 200, both directions, stop 10 to 60 points. In sample to 2024-12-31. Keep combinations with profit factor at least 1.3 and at least 100 trades. Use at most 200 runner minutes.

The agent asks for the costs, split date, gates and minutes if you leave any out, starts the run (`start_bulk_backtest`) and reads it when it finishes (`get_bulk_backtest`). You can also watch it in the repository's Actions tab, under Bulk backtest.

## Limits

| Limit | Value |
| --- | --- |
| Ideas per run | 50 |
| Combinations per idea / per run | 20,000 / 50,000 |
| Parallel shards | 20 (GitHub Free allows 20 jobs at once) |
| Survivors checked further | 500 per idea, 2,000 per run |
| GitHub minutes, private repository on Free | 2,000 a month, counted per job, each job rounded up to a whole minute |

A run costs about 1.5 minutes of setup per job (plan, each shard, combine) plus the compute, roughly 1 minute per 1.2 billion combination x bar steps. Example: 5,000 combinations on 100,000 bars is 5e8 steps, so one shard and about 5 minutes in all. The allowance resets on the 1st of each month. With no payment method on the GitHub account, runs stop when it is used up instead of being billed (GitHub billing docs as of December 2026; GitHub now states it as $12 of compute, which is 2,000 standard Linux minutes).

## Setup (once)

1. GitHub, Settings, Developer settings, Fine grained tokens: make a token for the Trading-Labs repository only, with **Actions: Read and write**.
2. Vercel project `trading-labs`: add `GITHUB_ACTIONS_TOKEN` (the token, marked Sensitive) and `GITHUB_REPO` = `SadamAnjaneyulu/Trading-Labs`, then redeploy.

The workflow uses the lake secrets that already exist: `HF_NAMESPACE`, `HF_BUCKET`, `HF_S3_ACCESS_KEY_ID`, `HF_S3_SECRET_ACCESS_KEY`. Results are stored in the bucket under `bulk/<run id>/` and in the research ledger.

## All stocks test

A spec with `"kind": "universe"` runs one fixed opening range breakout on every stored NSE share
(`engine/universe.py`). The agent starts it when `test_idea` is called with the symbol `ALL`. Plan downloads
the stock list from Groww and the industry of each company from NSE's index constituent file, and picks one
split date for all stocks (the newest 30% of NIFTY sessions are held back). Shards trade their share; reduce
adds them into all stocks, sectors and single stocks. Each trade puts in the same amount and a group's return
is the average stock's total, without compounding. Delisted companies are not stored, so results are
flattered by survivorship. When the message holds the whole rule and nothing else, the app starts the test from the
user's words without asking a model (`allStocksCall`). The page shows in sample first; held back results open only on the user's own click.

## Stock exam

A spec with `"kind": "stock_exam"` holds a run id and nothing else. The rule and the 50 drawn stocks are in the lake at
`bulk/<run id>/spec.json`, written by the web app through the engine, because this repository and its logs are public. No
step prints a name, a price or a result. The rules are in [METHODOLOGY.md](METHODOLOGY.md#the-final-exam). Only the signed
in user's press starts one.

**Other bulk specs are public.** An idea search or all stocks test sends its rule as a workflow input, and anyone can read
the inputs and logs of a public repository.
