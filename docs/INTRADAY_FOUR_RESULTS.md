# Intraday results for four markets

[Research run](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51972841405) · [Protocol at run time](https://github.com/SadamAnjaneyulu/Trading-Labs/blob/1ef2cb7931851def33141fc787a425cf59a1238c/docs/INTRADAY_FOUR.md)

One clock effect replicated. No trading rule cleared the positive net return test. All output below aggregates complete sessions from the Hugging Face lake. No raw bars are included.

| Market | Development sessions | Evaluation sessions | Evaluation period | Assumed round trip, points |
|---|---:|---:|---|---:|
| NQ futures | 873 | 370 | 2025-07-01 through 2026-12-23 | 1.26 |
| ES futures | 873 | 370 | 2025-07-01 through 2026-12-23 | 1.10 |
| Nifty spot | 1,200 | 355 | 2025-07-10 through 2026-12-22 | 15.40 |
| Bank Nifty spot | 1,200 | 355 | 2025-07-10 through 2026-12-22 | 38.30 |

Dates are the first and last qualifying sessions. The evaluation dates are later than training and were used in other studies. India excludes the reserved interval. The Indian costs approximate futures trading on an underlying that cannot itself be traded. Futures tests use raw contract prices during regular hours. No overnight exposure or intraday rolls.

## Findings

- **Time slots.** Nifty's 15:29 IST candle was green on 766/1,200 development days and 201/355 evaluation days. Its relative sign passed the weekly clustered test after Holm correction (evaluation adjusted p = 0.00129). Its average excess points did not (adjusted p = 0.313). The 5.20-point raw evaluation mean is below costs. The number of flat closes rose from 8 to 42 despite fewer days. Check closing prints against an independent futures feed. No other slot confirmed at 1, 5, 15 or 60 minutes.
- **First and third five-minute candle.** Green third after green versus red first, in evaluation, was 53.9% versus 50.8% NQ, 48.1% versus 47.5% ES, 50.9% versus 49.5% Nifty, 55.5% versus 51.6% Bank Nifty. No comparison was significant even before adjusting for the search. Training differences all had the opposite sign.
- **15-minute break.** Both pooled directions lost after costs in all four markets. NQ had 6,889 evaluation triggers. Fading earned 0.96 points gross per trade and lost 0.30 net. ES had 6,766 and lost 0.95 net fading. No weekday passed. The pooled Indian totals include special weekend sessions, 18 Nifty and 19 Bank Nifty evaluation triggers outside the weekday rows.
- **15-minute extremes.** The training 90th percentile of the greater of the two excursions at each clock time contained 94.7%, 95.4%, 95.9% and 98.2% of evaluation blocks in table order. That overcoverage means the estimates were conservative in this period. Separate one-sided 90th percentiles held jointly 88.1%, 90.1%, 89.8% and 94.3%. Use these as descriptive benchmarks, with no guarantee of containment.
- **Additional rules.** Ten rules and their inverses produced no confirmed net effect. NQ trading toward the longer wick when it exceeded 60% of the 15-minute range was positive after costs in both periods (+0.67 then +1.40 points), but its evaluation standard error was 0.94 points and raw p was 0.14. This was selected after reviewing the results and needs new data.

## Reproduce the tables

From the repository root with engine requirements installed and GitHub CLI access, run

```sh
gh api repos/SadamAnjaneyulu/Trading-Labs/actions/runs/51972841405/logs > study.zip
PYTHONPATH=services/engine python -m engine.four_results study.zip results
```

The archive of aggregate runner logs is subject to GitHub retention. The CSV files contain one row per market and sample for each item. In tests.csv each row compares both samples. Direction is the slot's signed outcome minus the day's average signed outcome. Excess is defined analogously in points. Candles use fractions, bounds use basis points, and net and fade deduct the listed round trip once. The bounds.csv columns maxUp and maxDown are observed extremes, never inputs for a trade. Each 15-minute block is anchored at its own opening print. The coverage table records whether the entire block stayed inside each boundary. The files never include raw prices.
