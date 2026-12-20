# Independent formula audit

An independent reviewer agent rechecked every formula in `services/engine` against the primary sources, without seeing the author's reasoning. Each finding below was fixed, and `services/engine/tests/test_audit_regressions.py` holds one test per finding.

## Verified correct as first written

- Sharpe on daily P&L over fixed capital, with flat days filled as 0, annualised by sqrt(days per year)
- Profit factor, win rate, non compounding return, drawdown with the starting capital as the first peak
- PSR (Bailey and Lopez de Prado 2012) and the expected maximum Sharpe for the DSR (Bailey and Lopez de Prado 2014), including the annual to daily conversion of the trial Sharpe spread
- PBO by CSCV: in sample winner, out of sample rank with average ties, omega = rank / (N + 1), share of logits at or below 0
- White's Reality Check: statistic, recentring by demeaning, joint row resampling, p-value with the +1 correction; stationary bootstrap
- Funded lab order of checks inside a day: daily limit, drawdown against the previous threshold, end of day trailing update with lock, pass, timeout

## Findings and fixes

| Severity | Finding | Fix |
| --- | --- | --- |
| Critical | Trades sorted by raw text, so `2025-1-10` sorted before `2025-1-9`; could crash or drop days | Sort by parsed (date, time, file order); ranges use min and max dates |
| Critical | Infinite or missing profit factor made the API return an error page | Non finite values returned as empty, with a separate infinite flag |
| Critical | No upper bound on max days allowed a request to run for hours | Max days limited to 1,000, enforced in the API and the simulator |
| Major | An impossible date such as 2025-02-30 crashed parsing | Skipped and counted as a rejected line |
| Major | Decimal commas and quoted numbers were misread or dropped | Delimiter detection, CSV quoting, decimal comma handling |
| Major | Minimum trading days counted flat days with no trades, which overstated pass rates | Separate mask of days with trades; the minimum counts only those |
| Major | Request sizes not capped (simulation chains, bootstrap loop, PBO splits) | Size caps; vectorised bootstrap; PBO samples 5,000 splits when there are more |
| Minor | Reality Check reported the highest Sharpe of any column next to the best mean column | Reports that column's own Sharpe and the maximum separately |
| Minor | Wald interval for the pass rate collapses at 0 and 1 | Wilson interval |
| Minor | Evaluations per funded account estimated from chains, biased low when chains run out | Exact 1 / p, and Wald's identity for expected days |
| Minor | NaN or infinity accepted in request bodies | Rejected by every input model |
| Minor | Zero variance reported a Sharpe of 0 | Reported as empty |
| Minor | Rules that cannot pass (minimum days above maximum, drawdown at or above account size) accepted | Rejected with a clear message |

## Code and security review

A second pair of reviewer agents checked the web app and the deployment files. Tenant isolation held: every action and read is scoped to the signed in user, with no mass assignment and no unsafe HTML. Fixed from that review:

- Saving a new backtest now always replaces DSR, top 5 share and N, so gates never grade a new backtest on evidence from the old trade list; the saved N is the one the DSR was computed with
- The database is no longer published on all interfaces and has no default password; the engine is not published at all, needs a shared token, and hides its API docs
- Trade dates are limited to 1970 to 2100 and spans to 60 years; the daily series is vectorised; PBO has a work budget and samples splits without building all of them
- At most two engine runs per user at a time; caps on stored strategies and saved funded runs
- Matrix parsing skips a header with a date column and never reads a blank cell as zero
- Cost stress uses the strategy's calendar (252 or 365); repeated query parameters no longer crash the Strategies page; repeated list names stay separate in Funded lab
- A page level error screen; non root containers; `.dockerignore` files; read only CI token

## Second audit: funded payouts, intraday rules, data lake

A fresh reviewer agent checked `funded.py`, the new parts of `trades.py`, `lake.py` and the new API endpoints, with repro scripts for each claim. `services/engine/tests/test_audit_v2.py` holds the regression tests.

Verified correct: the day level and trade level paths agree seed for seed when excursions are trivial; excursion order; daily loss limit in cap and fail modes; consistency window reset after payouts; Wilson interval; cost per funded account and Wald's identity; block bootstrap; time zone conversion outside daylight saving changes; session cutover; dedupe; atomic writes; resampling within sessions; path checks.

| Severity | Finding | Fix |
| --- | --- | --- |
| High | A payout could leave the balance under the trailing threshold, so the account breached on the next flat day | Withdrawable is now measured above the higher of size + buffer and the threshold |
| Medium | Any third column (symbol, notes) was read as MAE, so every row was rejected | MAE and MFE are read from columns named mae and mfe, or from a four column file with no header; other columns are ignored |
| Medium | Bars in the repeated daylight saving hour were merged into one, and missing local times were accepted | Such bars are rejected with examples |
| Medium | Timestamps with a UTC offset had the offset dropped (found while fixing the item above) | Timestamps with Z or an offset are taken as exact instants |
| Medium | Separate caps still allowed a request to run for a long time | One work budget over sims x days x trades per day across all runs |
| Medium | Resampling loaded the whole series | At most 3 million source bars; narrow the date range for more |
| Low | Uploaded CSVs stayed in the temp folder | Deleted after reading |
| Low | Invalid session cutover, trailing lock below the start threshold, max payout below min payout accepted | Rejected with a clear message |
| Low | Two ingests into one partition could lose rows | Writes take a lock |
| Low | A session could split across two year files; naive date bounds depended on the host zone | Year partition follows the session date; naive bounds are UTC |
