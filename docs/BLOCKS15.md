# Fixed 15 minute ranges: Nifty, Bank Nifty, Sensex

At each block start (09:15, 09:30, ... 15:15) the site fixes how far price is likely to go in that block, at 70, 80
and 90%. The range never moves afterwards. It says nothing about direction.

**Counted once on 25 December 2026** (https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51729874776).
Code: `services/engine/engine/blocks15.py` and `blocks15_study.py`, committed before the run.

Two ranges for each chance:

- **Whole block**: price never left it during the 15 minutes.
- **At the end**: price was inside it when the block ended.

## The saved model

One for each index, fitted only on that index's days before 18 November 2024 and not refitted since
(`FITTED_BEFORE` in `blocks15_live.py`). New days feed it; they do not change it. So the live ranges come from the
same model that was counted below, and any past day's ranges can be worked out again from its bars.

## How

1. A line predicts the size of the block's move from the time of day, what today and earlier days have done so far,
   the gap and India VIX. The 09:15 block has no bar of its own, so it has its own line.
2. The range is that size times a multiple taken from the 250 known days before (the same block's past moves).
   No bell curve is assumed.
3. Days from the held-back date are never fitted or counted.

A stochastic volatility filter (a hidden, mean-reverting variance, updated by each bar) was tried against the line.
It was slightly worse on all six markets, so the site uses the line.

## Nifty, Bank Nifty, Sensex (days before 15 November 2024)

How often it held (half width in index points, averaged over blocks).

| Market (days) | Kind | 70% | 80% | 90% |
| --- | --- | --- | --- | --- |
| Nifty (923) | whole block | 69.9% (±26.9) | 79.9% (±31.6) | 89.8% (±39.3) |
| | at the end | 70.1% (±18.8) | 80.0% (±23.9) | 89.8% (±31.7) |
| Bank Nifty (922) | whole block | 70.1% (±83.7) | 79.9% (±98.5) | 89.7% (±124) |
| | at the end | 70.2% (±56.3) | 79.9% (±71.7) | 89.6% (±97.6) |
| Sensex (254) | whole block | 71.0% (±106) | 80.4% (±125) | 89.4% (±157) |
| | at the end | 70.4% (±70.5) | 80.5% (±91.9) | 90.0% (±124) |

The 80% whole-block range in the busiest and quietest fifth of blocks:

| Market | Busy | Quiet | A range that only knows the time of day, busy and quiet |
| --- | --- | --- | --- |
| Nifty | 79.3% | 79.6% | 55.2% and 94.1% |
| Bank Nifty | 79.1% | 80.0% | 59.9% and 93.3% |
| Sensex | 77.9% | 83.6% | 51.5% and 91.7% |

This is what the model adds: the range widens before a busy block and narrows before a quiet one. Its error in the
size (QLIKE, lower is closer) was 0.19, 0.20 and 0.25, against 0.66, 0.72 and 0.69 for time of day alone.

The live code was then run once on the stored bars as if today were 14 November 2024
(https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51731026474). Its own record, over about 20 more days
than the study's, agreed within 0.6 points on every figure. The first reading of a day took 2 to 6 seconds on the runner.

## Year by year (whole block, 90%)

Counted on the same days (https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51734754175). Each day's range
uses only days before it, so these are walk-forward numbers.

| Year | Nifty | width | A range that only knows the time of day | Bank Nifty | Sensex |
| --- | --- | --- | --- | --- | --- |
| 2021 (from February) | 89.4% | ±39 | 90.5% | 90.0% | |
| 2022 | 90.3% | ±43 | 88.3% | 90.4% | |
| 2023 | 89.7% | ±31 | 93.4% | 89.3% | 89.7% (38 days) |
| 2024 (to 14 November) | 89.4% | ±48 | 82.8% | 88.9% | 89.5% |

Breaks bunch: in 0.8 to 5.6% of Nifty days (by year), 6 or more of the 25 blocks left the 90% range.

## Newer days: Nifty, 10 July 2025 to 22 December 2026 (355 days)

Range sizes fitted only on days before 18 November 2024. Other studies had read these days; this model had not been
fitted or adjusted on them.

| Kind | 70% | 80% | 90% |
| --- | --- | --- | --- |
| whole block | 67.2% (±31.1) | 78.8% (±37.2) | 89.9% (±46.9) |
| at the end | 67.4% (±21.1) | 78.3% (±27.3) | 89.3% (±37.1) |

**The 09:15 block was weaker here**: its 80% ranges held 68.5% (whole block) and 65.4% (at the end). It was left
as it is rather than widened to fit these days.

Corrected on 28 December 2026
(https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/52251895933). The first count gave every one of these
days the India VIX of 14 November 2024, because the study read VIX only up to the held back date. The live panel
always read each day's VIX. The first figures were 67.8, 79.3 and 90.1% (whole block), and 73.0 and 67.0% for 09:15.

Bank Nifty and Sensex have not been checked after 14 November 2024. Those days, and Nifty's from 18 November 2024 to
9 July 2025, stay held back.

## Also counted (not on the site)

| Market | Days | 80% whole block | 80% at the end |
| --- | --- | --- | --- |
| NQ | 963, to 23 December 2026 | 79.6% (±47.0) | 79.6% (±35.1) |
| ES | 963, to 23 December 2026 | 79.6% (±9.5) | 79.5% (±7.0) |

There is no live price feed for NQ or ES on the site, so they have no panel.

## Limits

- A range that holds 80% of the time fails 1 block in 5, and failures can come in runs.
- Expiry days and event days have not been counted on their own.
- The ranges are not saved to the forecast record. The panel shows today's blocks only.
