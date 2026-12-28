# Intraday bias: Nifty, Bank Nifty, Sensex options and ES, NQ futures

Run on 28 December 2026 with the stored data, on Kaggle (`services/kaggle_jobs/bias_sweep.py`). The rules are at the top of `services/engine/engine/bias_sweep.py`.

## What was tried

28,440 rows: every setup on all days and on each weekday.

- Nifty, Bank Nifty, Sensex: sell the call, put or both, at the money and 1, 2 or 3 strikes out, in every 5, 15, 30 and 60 minute window from 09:15 to 15:30.
- ES, NQ: buy, and sell, in every window from 09:30 to 16:00 New York time.
- Days held back for the final exam were not read. No minimum number of trades.

## Data used

| Market | Days | Sessions | Trades that had prices |
|---|---|---|---|
| Nifty | 1 Jan 2020 to 14 Nov 2024 | 1,208 | 99.7% |
| Bank Nifty | 1 Jan 2020 to 14 Nov 2024 | 1,208 | 99.4% |
| Sensex | 2 Jan 2023 to 14 Nov 2024 | 454 (137 with no weekly expiry) | 68.9% |
| ES | 28 Dec 2021 to 25 Jun 2025 | 876 | 99.7% |
| NQ | 28 Dec 2021 to 25 Jun 2025 | 876 | 99.7% |

A second way of pricing one expiry file in ten gave no differences (389,400 values). The desk's own metric function agreed on all 1,552 rows rechecked.

## Result against luck

| Market | Rows | Sharpe above 1 after costs | Luck alone: typical | Best row | Luck's best: typical, 95th |
|---|---|---|---|---|---|
| Nifty | 8,496 | 71 | 188 | 2.15 | 2.33, 4.46 |
| Bank Nifty | 8,496 | 142 | 211 | 3.24 | 2.44, 3.88 |
| Sensex | 8,496 | 339 | 970 | 5.40 | 5.95, 9.28 |
| ES | 1,476 | 1 | 52 | 1.15 | 1.88, 2.44 |
| NQ | 1,476 | 15 | 48 | 1.66 | 1.81, 2.22 |

No market passes. Fewer rows clear Sharpe 1 than luck alone would typically give, and no best row is above luck's 95th percentile. The luck figure assumes no row has any edge after costs, and option selling's rare large losses raise it, so this says the search cannot tell the winners from luck, not that each one is luck.

## The pattern

426 of the 552 Indian rows that pass start at 09:15, including all 71 Nifty ones. It shows in all three indices, but they are the same mornings, so this is not three separate confirmations.

The doubt is the fill: the sale is at the first recorded price of the day, with 1 point of slippage. Not yet tested: entering at 09:16, and larger slippage at the open.

## Best passing row in each market

| Market and setup | Trades | Win | PF | Sharpe | Return | Max DD | Trades/day |
|---|---|---|---|---|---|---|---|
| Sensex: sell call and put 3 strikes out, 09:15 to 09:20 | 308 | 74.4% | 4.22 | 5.40 | 15.38% | 0.81% | 0.68 |
| Bank Nifty: sell call and put 3 strikes out, 09:15 to 10:15 | 1,183 | 67.4% | 1.99 | 3.24 | 64.28% | 3.76% | 0.98 |
| Nifty: sell call and put 1 strike out, 09:15 to 10:15 | 1,186 | 57.7% | 1.49 | 1.90 | 29.58% | 2.56% | 0.98 |
| NQ: sell, Wednesdays 10:50 to 10:55 New York | 180 | 56.7% | 1.91 | 1.66 | 6.10% | 0.78% | 0.21 |
| ES: buy, Fridays 14:30 to 15:30 New York | 175 | 54.9% | 1.56 | 1.15 | 7.46% | 2.34% | 0.20 |

No ES or NQ row passes on all days.

## Weekdays

Sharpe of the three Indian rows above, by day:

| Setup | Mon | Tue | Wed | Thu | Fri |
|---|---|---|---|---|---|
| Sensex | 2.09 | 2.32 | 1.95 | 3.21 | 2.57 |
| Bank Nifty | 0.21 | 1.53 | 2.15 | 2.72 | 1.39 |
| Nifty | -0.26 | 0.78 | 1.15 | 1.77 | 0.94 |

Picking a day after seeing this table is another round of fitting.

## Limits

- No bid or ask prices are stored.
- Return is profit as a % of the index level or futures price, not of margin.
- The same days were read by earlier studies, so tries add up beyond this run.
