# Bulk backtests on GitHub Actions

For searches too big for one backtest call: many ideas, or grids of thousands of combinations. The work runs on GitHub's runners, in parallel, inside the free minutes, and the results come back to Trading Labs.

## What happens in a run

1. **Plan.** Counts every combination, estimates runner minutes and splits the work into up to 20 shards. It refuses the run when the estimate is above your `max_minutes`.
2. **Shards (in parallel).** Each shard runs its share of the combinations on **in sample bars only** (every session after `is_end` is dropped first), with the same simulator as a normal backtest: same fills, slippage, costs, sessions and intrabar rule. A trade still open at `is_end` closes at the last in sample bar.
3. **Combine.** Every combination gets the seven metrics and a deflated Sharpe whose trial count is every combination in the run plus every combination of your earlier bulk runs.
4. **Kill gates.** Your gates (for example `profit_factor >= 1.3` and `total_trades >= 100`, combined with `all` or `any`) drop combinations on their in sample metrics. Nothing here ranks or picks a best.
5. **Validation of survivors only.** The survivors of each idea are run on the full bars and get in and out of sample metrics, deflated Sharpe, PBO and any optional checks (walk forward, cost stress, Monte Carlo, regimes). Each validated series is logged as an out of sample look.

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
| Survivors validated | 500 per idea, 2,000 per run |
| GitHub minutes, private repository on Free | 2,000 a month, counted per job, each job rounded up to a whole minute |

A run costs about 1.5 minutes of setup per job (plan, each shard, combine) plus the compute, roughly 1 minute per 1.2 billion combination x bar steps. Example: 5,000 combinations on 100,000 bars is 5e8 steps, so one shard and about 5 minutes in all. The allowance resets on the 1st of each month. With no payment method on the GitHub account, runs stop when it is used up instead of being billed (GitHub billing docs as of December 2026; GitHub now states it as $12 of compute, which is 2,000 standard Linux minutes).

## Setup (once)

1. GitHub, Settings, Developer settings, Fine grained tokens: make a token for the Trading-Labs repository only, with **Actions: Read and write**.
2. Vercel project `trading-labs`: add `GITHUB_ACTIONS_TOKEN` (the token, marked Sensitive) and `GITHUB_REPO` = `SadamAnjaneyulu/Trading-Labs`, then redeploy.

The workflow uses the lake secrets that already exist: `S3_ENDPOINT`, `S3_REGION`, `LAKE_BUCKET`, `LAKE_S3_ACCESS_KEY_ID`, `LAKE_S3_SECRET_ACCESS_KEY`. Results are stored in the bucket under `bulk/<run id>/` and in the research ledger.
