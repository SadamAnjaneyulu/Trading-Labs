# NQ and ES | Conditional signals and two-day challenge results

[Main run](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51975747856) · [Execution checks](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51976930770) · [Dollar target model](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51976344608)

The study found no confirmed positive net edge. No primary evaluation group with 30 or more trades won at least 70%. A few smaller groups looked promising. These were found after examining many related ideas. Treat them as preconditions to test prospectively.

## Setup

Each instrument had 441 usable training days after warm-up, 371 validation days from January 2024 through June 2025, and 370 evaluation days from July 2025 through 23 December 2026. Other studies used these periods. The future is still an independent check. Incomplete sessions are omitted, so two consecutive eligible sessions can straddle a holiday or shortened day.

The overnight range spans 18:00–09:29 ET. At 09:30 arm longs in the top third and shorts in the bottom third. Wait for a one-minute close past the 09:30–09:45 opening range in that direction. An opposite break does not disarm. Last eligible close is at noon. Enter next minute open, exit after 60 minutes. The original [protocol](US_SELECTIVE.md) gives the full filter definitions. The [follow-up](US_FOLLOWUP.md) checks sensitivity after selection. The [barrier extension](US_BARRIERS.md) changes the objective to reaching a dollar amount before a stop.

| Setup | Validation net pts | Later trades | Won after costs | Later net pts | Double costs |
|---|---:|---:|---:|---:|---:|
| NQ overnight thirds | +6.48 | 165 | 55.2% | +5.96 | +4.21 |
| NQ thirds with active first 15 minutes | +6.68 | 98 | 58.2% | +10.89 | +9.14 |
| NQ thirds on CPI days | +31.07 | 8 | 62.5% | −8.16 | −9.91 |
| ES overnight thirds | −0.36 | 158 | 51.3% | +0.26 | −1.04 |
| ES thirds in high volatility | +2.00 | 78 | 59.0% | +2.42 | +1.12 |
| ES thirds on CPI days | +7.60 | 7 | 57.1% | +9.56 | +8.26 |

In NQ, 98 active-open trades averaged +10.89 with a weekly clustered standard error of 12.25 points. In ES, 78 high-regime trades averaged +2.42 with a 2.98-point standard error. Both are compatible with losses. CPI is an event-day flag only, derived from [BLS release records](https://www.bls.gov/bls/news-release/cpi.htm). The two CPI samples are too small to isolate a release effect.

Two exploratory variations approached 70%. On ES, use the prior regular session’s high and low for the thirds, require the previous five sessions’ average range to equal or exceed the 60-session average, and require the latest completed 15-minute volume at entry to meet its 20-session median at that hour. This yielded 32 of 51 wins in validation and 32 of 47 in evaluation. On NQ, use gap direction, a narrow opening range and high recent volume. The 25 wins in 36 evaluation trades followed just 13 in 27 validation trades. Each evaluation group spans only 28 active weeks.

## Learning objectives

For the next-block winner model, logistic regression and gradient boosting estimate long and short net-win probabilities independently. At 70% the first daily logistic signal traded twice in ES and won once. NQ had no such signals. The tree model had none at 70% in either instrument. There were no 80% signals in evaluation. ES showed a small reduction in Brier error against a constant baseline, which did not translate to a confirmed edge.

The dollar-target model used one $3,000 target with $900 risk or two $1,500 targets with $450 risk. No 70% or 80% signals occurred. A favorable-looking 20 MNQ one-trade setting with a 28.1% estimated probability threshold hit 14 of 40 later targets after 4 of 35 in validation. Average net dollars per trade flipped from −$371 to +$523. This variation was selected after seeing results. A stop can leave a challenge unresolved with a substantial loss.

## Understanding the tables

- scores.csv holds net points per trade before the account overlay. The mean test uses weekly clusters. p = 1 is assigned to groups with fewer than 30 active weeks or zero variance. The Holm adjustment includes the entire cross-market family per period. The screen yielded zero adjusted passes. The earlier study and this one are correlated.
- prop.csv holds rolling account attempts. Active counts require a first-day signal. Unconditional counts include days without trades. One day has 370 starts and two days have 369. At most two signals per day. The account flattens at a target or loss threshold. Time exits and per-trade risk differ from barriers.csv.
- sensitivity.csv and challenge_sensitivity.csv hold the follow-up. delay = 1 means an extra minute before entry with the original exit. cost_factor = 2 doubles fees and slippage. The stress column doubles the cost of that row again. cap = 25 denotes all wick trades. Other caps limit daily entries.
- barriers.csv reports fixed-stop policies. The prior-candle and outer-third comparators use the same hourly entry grid as ML. Their time entries differ from the ORB. The dollar model's win rate counts profitable timeouts, hit counts only a target. A high number of stopped attempts can coexist with low daily-limit breaches.
- Trading costs are proxies based on the larger contracts' prints. No exchange queue, spread history, order size impact, platform outages or news restrictions are simulated. No actual account is attached. Verify contract limits, consistency, minimum trading days and the exact drawdown definition with the firm. No signals from Volt Break or VWAP ADX were invented.

## Reproduction

With engine dependencies and scikit-learn 1.7.2, download each linked GitHub Actions log archive while available. Run from services/engine, naming the files main.zip, follow.zip and targets.zip.

```sh
python -m engine.us_selective_results main.zip results
python -m engine.us_execution_results follow.zip results
python -m engine.us_barrier_results targets.zip results
```

## When a 70% reading failed to translate into passes

Delaying the ES prior-thirds entry a minute while retaining the time exit increased winners from 32 to 33 out of 47 in evaluation. Validation yielded 31 of 51 with the delay. Double costs reduced the later count to 28. The delay was a sensitivity check after selection. The average evaluation net of 7.03 points has a weekly clustered standard error of 3.95 points, and there were only 28 active weeks.

Across 47 two-session attempts starting on an ES signal, the delayed rule passed 0, 4, 11 and 8 times at 5, 10, 20 and 40 MES. It breached 7, 20, 27 and 39 times respectively. Starting every eligible session gave 19 passes out of 369 at 20 MES, including attempts with no trade. The two-session pass rate depends strongly on which starts are counted. It is a descriptive replay only.
