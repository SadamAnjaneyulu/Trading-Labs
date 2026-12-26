# Prop desk

Use **Prop → Prop desk** at `/app/prop` to check a strategy against its earlier record or size several strategies for a simulation. The desk works from saved, closed trades. Checks run when you click **Check**. It has no access to broker positions, order entry or intraday margin.

## From research to a monitored strategy

1. Create a strategy in **Strategies**. Choose the correct market. Indian options and equity use INR. The other registry markets currently assume USD. No currency conversion takes place.
2. In **Performance**, load a normalized CSV or paste one closed trade per line. Use a consistent trading day, currency, net P&L after costs and position size. For Indian derivatives, keep lot multipliers consistent across historical changes. For overnight futures, assign fills to the correct exchange session before importing. Check the number of parsed trades against the source.
3. Compute metrics, choose the strategy and save as **Backtest**. To replay, pick **Historical replay** and the first day to monitor. At least 100 earlier trades, including wins and losses, are required. Choose the split before looking at results. Replaying an uploaded list is exploratory and does not certify an untouched holdout or modify the research engine’s series locks.
4. For a forward check, repeat the import with the entire paper or live history, choose **Forward**, select its type and source, then confirm replacement. A new forward import replaces the previous snapshot for that strategy. Use separate strategies to retain independent account or paper histories. The first forward day must follow the last backtest day. Earlier summary-only results need a fresh export. Editing summary fields manually does not change the trade histories used here.
5. Choose **Saved forward exports** and check one or more strategies. Select **Drawdown** for the risk comparison or expand **Status changes** for the most recent 20 transitions. Confirm the observation end date before acting on a flag. Review changed fills, costs, size and market conditions. A normal status cannot establish profitability.

Example normalized input, with synthetic values only

```csv
date,pnl
2025-08-11 10:15,125.50
2025-08-11 14:00,-80
2025-08-12 09:45,40
```

The parser sorts by day, time and file order. The forward snapshot stores ordered days and P&L, source label, paper/live flag, count and update time. The original broker file and credentials are unnecessary. Use the existing MAE/MFE fields on backtest imports for intraday Prop sim checks. No open-trade excursions enter the health calculation.

## Reading the numbers

The engine samples the earlier backtest with replacement using seed 1. The chart rebases the last 100 monitored trades, or all available if shorter, at zero. Its bands use 2,000 simulated paths and the 5th, 25th, 50th, 75th and 95th percentiles at each step. These are pointwise intervals. Crossing one during a path can happen even with unchanged performance.

For each of 10, 20, 30, 50 and 100 trades, 10,000 draws provide reference distributions for net P&L and maximum drawdown. Percentile ranks count ties at half weight. P&L requires a complete observed window. All drawdown rows compare the current decline from the highest cumulative closed balance since monitoring began, including zero, to the simulated maximum for that horizon. The full history determines alerts even when the chart shows a shorter window.

Warning begins at the 95th percentile of 10-trade maximum drawdown. Critical begins at the 100-trade equivalent. The highest alert persists until the decline falls to half the warning threshold or less. Independent sampling misses serial dependence and regime changes. These are review signals, never automatic stop orders.

## Portfolio and payout simulation

Choose up to ten strategies with a common currency and calendar. Set a daily volatility budget and relative weights. The engine uses the intersection of pre-split histories, requires at least 20 days and aligns flat days as zero. The 252-day calendar includes traded weekends across the basket. There is no exchange holiday feed. Missing data can look like a flat day.

Each target share is its weight divided by total weight. Divide the share of the budget by the sample standard deviation of daily P&L, then round down. Units multiply the imported size. A zero-unit row blocks the handoff. The portfolio deviation and drawdown use the resulting combined daily series. The allocation does not optimize returns or cap losses. Correlations can change.

**Load sizes into Prop sim** carries the sizes, calendar and split into the existing form. Review fees and current evaluation and funded terms in the same currency. Presets are numeric and do not convert currencies. Enable payouts to see the fraction of all simulated funded accounts reaching each milestone, up to six or the firm's lower cap. An account can receive a payout and subsequently breach. The separate pre-payout breach figure counts only accounts that breached with zero payouts. Simulation intervals capture sampling uncertainty conditional on the history and rules.

## Recording review

| Approximate time in Matfinog.mp4 | Observation | Trading Labs implementation |
| --- | --- | --- |
| 01:45–03:25 | Account overview, health list, simulation bands, strategy selection | On-demand health table and chart. Historical replay and forward exports have distinct labels. |
| 03:50 and 17:20 | Four strategies, equal risk, size changes and payout odds | Relative or equal weights, whole units, correlation table and rule-driven Prop sim. No firm terms are hardcoded. |
| 05:20–08:00 | Strategy parameters, enable orders and broker working orders in a separate terminal | Execution is separate from this research workflow. |
| 18:20–19:22 | Overnight location filter, opening breakout and a separate move-band example | The research library includes an original, testable interpretation of the overnight setup. Session boundaries for the move-band example remain ambiguous. |
| 19:50–21:20 | Short and long trade windows, percentile tables, recovery and alerts | Both bands and limits use only earlier trades to avoid calibrating against the period being judged. |
| 22:20–29:20 | Working stops, logs, combined exposure and the risk of losing connectivity | A future broker service needs reconciliation and independent risk controls. A closed-trade export cannot confirm a protective order. |

Request `get_example_code` with name `overnight_thirds` from the research agent, REST or MCP. This NQ hypothesis assumes open-stamped 15-minute bars in Chicago time, midnight to 08:30 for the overnight range, 08:30–08:45 for the opening range, and an 08:30–15:00 cash session. The recording mixes chart and input time zones. Verify them against your data. The example uses a 0.67/0.33 open-location filter, next-open entry by noon, a stop 0.30 times the mean of the previous 15 cash-session true ranges from the signal close, a 3R target and a 14:30 exit. It checks the intrabar policy and applies supplied costs. It requires complete cash sessions and skips days missing overnight bars. Check holidays, gaps, ticks and slippage before interpreting results. No performance claim is implied.

## Deployment and broker boundary

Deploy the updated engine and apply the additive Prisma migration `20261221000000_forward_snapshot` to the corresponding PostgreSQL database before serving the web release. The existing Vercel web production build runs migrations. A preview needs a migrated, isolated database and the matching engine URL and token. Market data stays in the storage bucket. No storage changes are needed.

Groww, ICICI Direct, Zerodha, NinjaTrader, Tradovate, Rithmic and ProjectX are provenance labels for normalized files. There are no native parsers or authenticated broker sessions. For a future integration, first verify the specific broker or prop firm's permissions, routing platform, API access and automated trading rules. Map the account, instrument, expiry, lot or point value, timezone and strategy to each fill. Reconcile read-only positions, executions, fees and protective orders against broker statements before testing a paper adapter. An always-on worker should handle disconnects, duplicate events, risk limits and emergency stop independently of Vercel requests. Live routing requires a separate activation decision.

## Firm accounts (/app/funded)

- Rules: `apps/web/src/lib/propFirms/catalog.ts`. Each firm lists the pages they were read from and each account lists what is not copied. Change a rule there and move `CHECKED` forward.
- Instant accounts (`instant: true`) have no evaluation. The engine runs only the funded account (`/funded/simulate` with `instant`), and there is no today's pick.
- Rule page check: `/api/rules/check` (daily, `vercel.json`) reads every source page and stores the money amounts, percentages and limits on it (`RulePage` table), plus the clock times on the closing-time pages. A change shows a warning on the firm until `CHECKED` passes it. Some firm sites refuse a server; the page then says they were not read.
- Automatic rule changes: `specs.ts` names the table cell a rule sits in. The check changes a rule only after it has first read the catalog's own value from that cell, then sees one new value on two days, within bounds (`reader.ts`). Changes are stored in `RuleReading`, applied on top of the catalog (`overrides.ts`) and listed on the page. To undo one, delete its row; to stop following a rule, remove it from `specs.ts`.
- Passed exams as trade lists (`lib/examSources.ts`, `lib/examLists.ts`): a US futures final exam sat from 25 December 2026 keeps its trades at one contract (`FinalExam.trades`). Prop sim offers it when it passed on unseen or new days and the idea never failed an exam. Several exams are cut to the days they all cover, and need 30 of them. An exam list cannot be mixed with saved or pasted lists. Older exams kept no trades and are not offered.
- Closing times: `HOURS` in `catalog.ts`. Prop sim counts an exam's trades that were still open after the chosen firm's time and warns; it does not re-close them. The exam panel warns before the days are used when a futures rule has no closing hour early enough. The daily check flags a changed hours page but never changes the time.
