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
