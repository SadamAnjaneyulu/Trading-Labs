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

## The filter: nearby settings and both halves

`engine/bias_filter.py`, run on Kaggle by `services/kaggle_jobs/bias_filter.py`. The owner chose "every check makes money" (net return above 0 after costs, on the same days and weekday).

A winner survives only if all of these make money: the strike one step nearer and one step farther (India), the next shorter and next longer window from the same start, the same window started 1 and 5 minutes earlier and later, and the winner itself on each half of the days. A step outside the grid or the session is not a check.

| Market | Winners | Survive | On all days | Luck alone: typical | Luck: 95th |
|---|---|---|---|---|---|
| Nifty | 71 | 2 | 0 | 102 | 336 |
| Bank Nifty | 142 | 14 | 0 | 102 | 226 |
| Sensex | 339 | 74 | 3 | 310 | 519 |
| ES | 1 | 1 | 0 | 23 | 37 |
| NQ | 15 | 4 | 0 | 20 | 33 |

Fewer rows survive than pure noise would typically leave, so the filter does not show the survivors to be more than luck.

All-day survivors, all on Sensex (about 15 months of weekly options):

| Setup | Window | Sharpe | First half | Second half |
|---|---|---|---|---|
| Sell ATM put | 09:15-10:15 | 2.06 | 0.54 | 2.95 |
| Sell OTM2 put | 09:15-10:15 | 2.45 | 1.64 | 3.07 |
| Sell OTM1 put | 13:15-14:15 | 1.09 | 0.40 | 1.49 |

**The 09:15 fill.** Of 426 Indian winners starting at 09:15, 252 lose money when started at 09:16 and 352 when started at 09:20. 66 survive every check. One minute bars cannot say whether the first price was tradeable.

**Picking on past years** (removes nothing). Rows with Sharpe above 1 on all earlier years, measured on the next year:

| Market | Picked, made money | All rows, made money |
|---|---|---|
| Nifty | 64% | 4% |
| Bank Nifty | 62% | 11% |
| Sensex (2024 only) | 74% | 15% |
| ES (22 picks) | 9% | 12% |
| NQ | 41% | 35% |

In India the past picks did carry over, but they are mostly the same 09:15 rows with the same doubt about the fill. In ES and NQ they did not.

## Weekday combinations against a luck bar

`engine/bias_days.py`, run on Kaggle by `services/kaggle_jobs/bias_days.py`. Every setup traded on each of the 31 sets of weekdays: 146,940 rows. A weekend special session counts only in "All days".

The luck bar is White's Reality Check: every row's average taken out, the days resampled 1,000 times, and the 95th percentile of the best Sharpe across a market's rows. Checks are the filter's, on the same day set.

| Market | Tried | Sharpe above 1 | Pass checks | Best Sharpe that passes | Bar | Beat it |
|---|---|---|---|---|---|---|
| Nifty | 43,896 | 418 | 2 | 1.18 | 4.46 | 0 |
| Bank Nifty | 43,896 | 939 | 46 | 2.37 | 3.88 | 0 |
| Sensex | 43,896 | 1,636 | 257 | 4.35 | 9.31 | 0 |
| ES | 7,626 | 1 | 1 | 1.15 | 2.53 | 0 |
| NQ | 7,626 | 41 | 11 | 1.43 | 2.35 | 0 |

Nothing beats luck. The bar is strict, so this says the search cannot separate an edge from chance, not that there is none.

**Cutting losing days.** Days chosen on earlier years only (every weekday that made money), tested on the next year, for 948 setup-years where a day was cut: 45% made money against 36% trading all five days, 26% against 23% stayed above Sharpe 1, and the cut version did better 65% of the time. Most still lost money, and trading fewer days of a losing setup loses less by itself.

**The calendar has changed since these days.** Bank Nifty weekly options ended in November 2024 ([Zerodha notice](https://zerodha.com/marketintel/bulletin/392870/discontinuation-of-weekly-derivatives-contracts-from-november-2024)), so its rows here cannot be traded as tested. Nifty's weekly expiry moved to Tuesday and Sensex's to Thursday in September 2025 ([summary](https://upsides.in/blog/option-expiry-dates-2026-nifty-sensex/)). Weekday patterns from 2020 to 2024 are likely tied to the old expiry days (not tested).

## Sessions to expiry, and the held-back days

Rules written and committed before the run (`engine/bias_oos.py`, asked for on 29 December 2026).

- **Choosing days only:** India to 17 November 2024, ES and NQ to 25 June 2025.
- **Expiry sets:** the weekday search again, with a day's group being the sessions left to the expiry it trades: 0 (expiry day), 1, 2, 3, or 4 and more. All 31 sets, the same checks and luck bar. India only.
- **Frozen:** every weekday or expiry row that passed all checks on the choosing days.
- **New days:** everything after the choosing days, to 24 December 2026: from 18 November 2024 in India, from 26 June 2025 for ES and NQ. Costs, lot sizes and strikes are unchanged. An option is still traded only within 7 days of its expiry, so BANKNIFTY trades only the last week of each month once its weekly options end.
- **Measured:** each frozen row's seven numbers; how many made money and had a Sharpe above 1, against the same for all rows and all winners; and White's Reality Check over each market's frozen rows.
- **These days are not clean.** NIFTY was already marked seen to 24 December 2026, and ES and NQ were read by other studies. The rules were not chosen on them, but treat the result as `CONTAMINATED OOS`. This run also spends them for BANKNIFTY and SENSEX.

### Result (29 December 2026, Kaggle versions 10 and 11)

The choosing-day numbers matched the earlier weekday run exactly. Expiry sets on the choosing days: nothing beat luck in any index.

| Market | Picks frozen | Made money on new days | Sharpe above 1 | Beat luck | Luck bar |
|---|---|---|---|---|---|
| NIFTY | 3 | 2 | 0 | 0 | 1.59 |
| BANKNIFTY | 100 | 56 | 3 | 0 | 3.99 |
| SENSEX | 486 | 350 | 128 | 4 | 2.73 |
| ES | 1 | 0 | 0 | 0 | 1.55 |
| NQ | 11 | 3 | 1 | 0 | 2.15 |

The four that beat luck are one trade: SENSEX, sell the call and put one strike out, 09:15 to 10:15, on overlapping sets of days counted from expiry (new-day Sharpe 2.84 to 3.11).

**Stress run (`engine/bias_stress.py`): it does not survive a later entry.** New days, Sharpe:

| Days | As tested | 1 minute later | 5 minutes later | 3 points slippage | Without best 10 days |
|---|---|---|---|---|---|
| 0d+3d | 2.84 | 0.43 | 0.41 | 2.38 | 1.92 |
| 0d+2d+3d | 3.07 | 0.25 | -0.19 | 2.47 | 2.21 |
| 0d+3d+4d+ | 2.87 | 0.05 | 0.00 | 2.25 | 1.98 |
| 0d+2d+3d+4d+ | 3.11 | -0.06 | -0.52 | 2.37 | 2.27 |
| All days | 3.36 | -0.35 | -0.12 | 2.49 | 2.60 |

- The profit is in the price of the first minute. Whether it can be sold at that price cannot be told from 1 minute bars, and no bid or ask is stored.
- The days sets add nothing: the same trade on all days does as well.
- SENSEX data has holes: on new days only 383 of 520 sessions had a price for this trade, and 34 sessions from July 2026.

So no edge is proven. To settle the open print, record the live bid at 09:15 for some weeks and compare it with the bar's open.

These days are now listed in `apps/web/src/lib/research/studies.ts`.

## What all the rows say (29 December 2026)

`engine/bias_describe.py`, Kaggle versions 12 and 13. Every row of the first sweep (28,440), on the choosing days only (India to 17 November 2024, ES and NQ to 25 June 2025). Groups are by side, strike, window length, start hour and weekday. Windows overlap and weekday rows reuse the same days, so rows are not independent: this is a map for forming hypotheses, not a set of tests. Means are basis points (0.01%) of the index level or futures price per trade, averaged over rows.

| Market | Gross edge a trade (bp) | Cost a trade (bp) | Net a trade (bp) |
|---|---|---|---|
| NIFTY sell one leg | 0.13 to 0.17 | about 1.8 | about -1.6 |
| NIFTY sell call and put | 0.27 to 0.34 | about 3.5 | about -3.2 |
| BANKNIFTY one leg / both | 0.13 to 0.26 / 0.42 to 0.48 | about 1.1 / 2.3 | -0.9 / -1.9 |
| SENSEX one leg / both | 0.17 to 0.21 / 0.34 to 0.40 | about 0.7 / 1.4 | -0.5 / -1.0 |
| ES buy or sell | about 0 | about 2.3 | about -2.3 |
| NQ buy or sell | about 0 | about 0.7 | about -0.8 |

Observations:
1. **Costs are 5 to 10 times the gross edge** on average, so most rows lose. Strike distance changes almost nothing.
2. **No direction.** Selling only calls and selling only puts earn the same gross, and ES and NQ buying and selling mirror each other near zero. What is earned in options is the premium for selling volatility, not a call on direction.
3. **Gross edge grows about in step with the hold time** (NIFTY call and put: 0.13, 0.38, 0.71, 1.33 bp for 5, 15, 30 and 60 minutes) while cost per trade stays fixed. A rough break-even hold is about 2.4 hours for NIFTY and under an hour for SENSEX. SENSEX 60 minute rows are the only group with a positive mean net (+0.3 to +0.5 bp). The sweep stopped at 60 minutes, so anything longer is not tested.
4. **Gross edge sits in the first and last hours.** Start hour 09:00: NIFTY call and put 1.35 bp, BANKNIFTY 1.92, SENSEX 1.86. 14:00 to 15:30: 0.3 to 0.8. 10:00 to 13:00: about 0.05 to 0.2. The 09:00 hour is mostly the 09:15 print, which a stress run showed cannot be relied on (see above).
5. **Expiry days earn more.** Gross edge of call and put by weekday is highest on Thursday for NIFTY (0.45) and BANKNIFTY (0.77), and on Friday for SENSEX (0.47), which were their weekly expiry days in these years. Monday is lowest everywhere.
6. **US clock time:** gross a trade stays within +/-0.4 bp for every start hour and side, with signs that flip from hour to hour.

Caveats: short options are paid for crash risk, so a positive average is not free (a stop was not tested); the first-hour numbers rely on the unreliable first print; and reading about 25 tables to choose hypotheses is itself a selection step.

Hypotheses to test next, frozen before running, on days that no one has read (forward paper trading now):
- **H1 Hold longer.** Selling a call and put for 90 to 240 minutes covers its fixed cost. Fails if net stays below 0 after a 1 minute later entry or if the gain comes from a few days.
- **H2 Expiry day only.** The premium is earned on expiry day because time value decays fastest. Fails if the edge does not move with the exchange's expiry days (Nifty moved from Thursday to Tuesday in September 2025).
- **H3 Last hour.** Time decay late on expiry day pays for the cost. Fails if net is below 0 with 3 points slippage.
- **H4 US clock only has nothing.** An edge in ES or NQ needs a condition (gap, volatility, event) giving an expected move of at least 3 times cost. Fails if conditioned rows show no better gross than unconditioned.

## The four hypotheses, tested (29 December 2026)

`engine/bias_hyp.py`, Kaggle versions 14 and 15, **choosing days only** (India to 17 November 2024, ES and NQ to 25 June 2025). Rules as in the list above, with details set when the plan was approved: the ES and NQ gap and range limits use only the days before each day (60 days needed first, so the first 60 days are not traded); "biggest third" is of the absolute gap; India's 09:30 start is 15 minutes after the open. A row survives only if its Sharpe beats the luck bar of its hypothesis and market (95th percentile of the best of its rows after resampling days), and it still makes money entering and leaving 1 minute later, at 3 points slippage an order, and without its 5 best days. A row that ends at 15:30 cannot be tested 1 minute later, so it cannot survive.

| Hypothesis | Market | Rows | Best Sharpe | Luck bar | Beat luck | Survive | Mean net a trade (bp) |
|---|---|---:|---:|---:|---:|---:|---:|
| H1 all days | NIFTY / BANKNIFTY / SENSEX | 56 each | -0.10 / 0.88 / 1.59 | 1.49 / 1.40 / 2.59 | 0 / 0 / 0 | 0 / 0 / 0 | -2.67 / -0.71 / +0.31 |
| H2 expiry days | NIFTY | 56 | 0.79 | 1.60 | 0 | 0 | -0.51 |
| H2 expiry days | BANKNIFTY | 56 | 1.89 | 1.48 | 3 | 3 | +2.25 |
| H2 expiry days | SENSEX (67 days) | 56 | 3.80 | 2.66 | 6 | 5 | +1.31 |
| H2 other days | NIFTY / BANKNIFTY / SENSEX | 56 each | -0.94 / 0.71 / 2.28 | 1.53 / 1.49 / 2.84 | 0 | 0 | -3.25 / -1.50 / +0.04 |
| H3 expiry, last hour, 3 pt | NIFTY / BANKNIFTY / SENSEX | 6 each | -1.09 / 0.43 / 1.09 | 1.07 / 1.05 / 1.87 | 0 | 0 | -5.75 / +0.04 / -0.60 |
| H4 flagged days | ES / NQ | 36 each | 0.05 / 0.80 | 1.56 / 1.59 | 0 | 0 / 4 (gross 3x cost only) | n/a |

What this says:
- **H1 fails.** No hold of 90 to 240 minutes beats luck, and Nifty and Bank Nifty lose on average after costs.
- **H2 is the only live idea.** The same trade is worse on every other day, and on expiry days the average gross is 3.0, 4.4 and 2.6 bp against 0.5 to 1.0 bp on other days. Bank Nifty (254 expiry days) and Sensex (67) pass, Nifty does not (its costs are higher, and it flips to a loss at 3 points slippage). Best Bank Nifty row: 11:45 to 13:45, Sharpe 1.89, 15.0% return, 5.9 bp net a trade, still positive late, at 3 points and without its best 5 days. Best Sensex row: 12:45 to 14:45, Sharpe 3.80, 67 trades.
- **Why it still is not an edge.** (1) The 3 passing Bank Nifty rows and 5 Sensex rows are overlapping versions of one trade. (2) Three markets were tested, so one of them passing a 95% bar happens about 1 time in 7 with no edge anywhere. (3) The expiry-day idea came from reading the weekday tables first. (4) Bank Nifty weekly options ended in November 2024, and the exchanges moved other expiry days in 2025, so these exact days do not exist now. (5) Sensex has 67 trading days.
- **H2's own test is not run.** Whether the edge follows the exchange's new expiry days needs 2025 data, which is already seen. It can only be answered by paper trading.
- **H3 fails.** Last hour of expiry day, 3 points slippage: nothing beats luck; Nifty loses 5.8 bp a trade.
- **H4 fails.** No ES or NQ row beats luck (best Sharpe 0.05 and 0.80). Four NQ rows clear 3 times cost in gross points and hold entering 1 minute late, on 308 flagged days (NQ gross 5 to 8 points against 0.7 on all days), but with Sharpe 0.4 to 0.8 they are inside what luck gives. The count "gross above all-days gross: 18 of 36" is half by construction, because buy and sell mirror each other. The first-minute rows still depend on the 09:30 print. Contract rolls in the raw front contract may add a few false gap days.

## SENSEX expiry day iron butterfly (30 December 2026)

`engine/bias_fly.py`, Kaggle version 16. The owner's spec: expiry days only; in at the 12:45 open, out at 14:45 (close of the 14:44 bar); sell the ATM call and put; buy a call and a put 2.5% of the index away (rounded to the 100 step); each sold leg is bought back when a 1 minute high reaches 1.5% above its entry price; the other legs stay until 14:45. Costs: 1 point slippage an order plus charges. A day with any leg unpriced at the 12:45 open or the 14:44 close is left out, nothing is filled from nearby minutes. Seen days are CONTAMINATED OOS. The straddle without a stop reproduces the sweep's own trade on all 67 choosing days (0 differences, Sharpe 3.80, return 5.13%).

| Variant | Days | Trades | Win % | PF | Sharpe | Return % | Max DD % | Mean net (bp), 95% range |
|---|---|---:|---:|---:|---:|---:|---:|---|
| **Butterfly with the stop (the spec)** | choosing | 56 | 0.0 | 0.00 | -5.87 | -1.68 | 1.68 | -3.0 (-3.1 to -2.9) |
| Butterfly, no stop | choosing | 56 | 78.6 | 8.89 | 3.49 | 4.16 | 0.10 | 7.4 (5.0 to 10.1) |
| Straddle, no stop | choosing | 67 | 80.6 | 8.11 | 3.80 | 5.13 | 0.24 | 7.7 (5.3 to 10.1) |
| Straddle with the stop | choosing | 67 | 1.5 | 0.15 | -3.32 | -0.96 | 1.07 | -1.4 (-1.8 to -0.8) |
| **Butterfly with the stop (the spec)** | seen | 77 | 2.6 | 0.07 | -5.29 | -2.17 | 2.17 | -2.8 (-3.2 to -2.3) |
| Butterfly, no stop | seen | 77 | 66.2 | 1.12 | 0.23 | 0.49 | 0.92 | 0.6 (-3.4 to 4.3) |
| Straddle, no stop | seen | 87 | 67.8 | 1.24 | 0.49 | 1.13 | 1.06 | 1.3 (-2.4 to 4.9) |

Stresses on the spec: entering 1 minute later, Sharpe -4.90 (choosing) and -2.53 (seen); 3 points slippage, -5.90 and -5.94. Without the stop, the butterfly on the choosing days keeps Sharpe 3.37 entering 1 minute later and 2.93 at 3 points slippage, and 2.81 return without its best 5 days.

What this says:
- **The stop as specified is not a stop, it is a loss.** A rise of 1.5% above the entry price is a point or two, and a 1 minute high passes it in the entry minute: the call leg stopped on 132 of 133 days and the put leg on 132, the median stop minute was the entry minute, and 131 days had both stopped. Every trade then pays the slippage and charges of a round trip for nothing: win rate 0 to 3%, about -3 bp a trade.
- **Without the stop the trade is the straddle with cheap insurance.** On the choosing days wings cost about 1.3 bp a trade (7.4 against 8.7 on the same 56 days) and bought no visible reduction in drawdown, because a loss of the size the wings insure never occurred in 56 days.
- **The edge does not hold on the seen days.** Without the stop, the same butterfly shows Sharpe 0.23 and an average of 0.6 bp (range -3.4 to 4.3) on 77 days, against 7.4 bp on the choosing days. The straddle shows 1.3 bp (range -2.4 to 4.9). Seen days are not independent of earlier reads, so this is not a clean test, but it is the first look at these days for this trade and it shows no edge.
- **Coverage:** 56 of 67 choosing expiry days and 77 of 113 seen expiry days had every butterfly leg priced at both times; the straddle was priced on 67 and 87. Far-out wings often have no print at the exact minute.
- A stop at 150% of the entry price (50% above) was offered as option A and not chosen. It is not run.

## SENSEX expiry day straddle, expiry by expiry (30 December 2026)

`engine/bias_straddle.py`, Kaggle version 17. The same 12:45 to 14:45 trade without stop or wings, ATM and 1, 2 and 3 strikes out, on all 180 expiry days (67 choosing, 113 seen = CONTAMINATED OOS). The ATM straddle matches the sweep on every day. Per expiry, month and year tables are in `sensex_expiry_straddle.xlsx` (points; rupees a lot at today's lot of 20, overstated before late 2024).

| Strike | Days | Priced | Win % | Avg points per expiry | Avg premium collected | Worst expiry |
|---|---|---:|---:|---:|---:|---:|
| ATM, choosing | 67 | 67 | 80.6 | +57.3 | 220 | -160 |
| OTM 1, choosing | 67 | 67 | 85.1 | +52.2 | 142 | -137 |
| OTM 2, choosing | 67 | 67 | 89.6 | +44.9 | 96 | -82 |
| OTM 3, choosing | 67 | 67 | 89.6 | +35.8 | 67 | -21 |
| ATM, seen | 113 | 87 | 67.8 | +11.1 | 269 | -569 |
| OTM 1, seen | 113 | 86 | 72.1 | +19.2 | 182 | -537 |
| OTM 2, seen | 113 | 86 | 74.4 | +15.2 | 130 | -478 |
| OTM 3, seen | 113 | 83 | 77.1 | +17.1 | 96 | -399 |

By year (ATM, average points per expiry): 2023 (from August) +28.7, 2024 +62.0, 2025 +22.2, 2026 -5.9 (win 52%, only 29 of 52 expiry days priced). The fall is mostly 2026, plus single days such as 11 February 2025 (-569 points). Option prices are missing on many 2026 expiry days, so the seen-day averages rest on a thinning sample and could be biased either way.

## Rerun on the filled Sensex option data (2026-12-30)

The missing Sensex option prices were filled and the same code and rules were run again (Kaggle versions 18 and 19, once each). Nothing about the rules changed.

Reproduction: every price that existed in the earlier run came out the same (largest difference 0 points), so the choosing-day results are unchanged. What changed is coverage on the seen days: the ATM straddle is now priced on 110 of 113 seen expiry days (was 87), the butterfly on 109 (was 77). Three expiry days stay unpriced (10 Jan, 17 Jan and 7 Feb 2025).

All seen days remain CONTAMINATED OOS. The newly priced days are fresher, not clean.

| Straddle, no stop, seen days | Priced | Win % | Avg points per expiry | Sharpe |
|---|---|---|---|---|
| ATM, now | 110 | 66.4 | +10.1 | 0.53 |
| ATM, priced in the earlier run | 87 | 67.8 | +11.1 | n/a |
| ATM, newly priced | 23 | 60.9 | +6.2 | n/a |
| OTM 1, now | 109 | 68.8 | +13.2 | 0.74 |
| OTM 2, now | 110 | 71.8 | +14.2 | 0.93 |
| OTM 3, now | 110 | 75.5 | +15.1 | 1.21 |

The OTM 1 strike straddle on newly priced days lost on average (-9.2 points over 23 days).

Butterfly on the seen days, now: as specified (stop 1.5% above entry) 109 trades, Sharpe -3.84; without the stop Sharpe -0.09 (mean -0.2 bp, 95% range -3.2 to +2.8), against +0.23 before the fill. One minute later: no-stop Sharpe -0.29. At 3 points of slippage: -0.78.

Per year, ATM average points per expiry: 2023 +28.7, 2024 +62.0, 2025 +22.2, 2026 -0.6 (52 priced days, win 56%).

Reading: the filled data does not rescue the seen days. With full coverage the no-stop butterfly is no better than zero, and the straddle's seen-day edge shrinks and does not survive 3 points of slippage (Sharpe 0.07). The expiry day idea still rests on 67 choosing days.

## Selling at the 1 SD levels from 12:30 (2026-12-30)

Asked by the owner. Code `engine/bias_sd.py` (commit 4f83348, committed before the run), Kaggle version 20, run once. Rules, all option A on the owner's card: the 1 SD level is the walk-forward forecast of the variance still to come at 12:30 (`update_study`), centred on the 12:30 index open; sell the call at the first strike at or above the upper level and the put at the first strike at or below the lower level; in at the 12:30 open, out at the 15:00 close (14:59 bar); no stop; 1 point slippage an order plus charges. Days are all sessions from the first priced day (NIFTY and BANKNIFTY 18 Feb 2021, SENSEX 7 Nov 2023), expiry days shown apart. Choosing days end 17 Nov 2024; later days are seen (CONTAMINATED OOS). Tries: 3 markets x 2 views, no luck test.

How often the index stayed inside the levels (all days, choosing / seen):

| Market | Close inside | Never touched until 15:00 | Never touched until the close |
|---|---|---|---|
| NIFTY | 70.8 / 70.8% | 60.0 / 55.5% | 48.1 / 45.8% |
| BANKNIFTY | 71.1 / 74.1% | 58.5 / 56.5% | 49.0 / 48.9% |
| SENSEX | 72.2 / 70.5% | 58.7 / 57.2% | 51.2 / 48.4% |

Result after costs, all days: NIFTY Sharpe -3.09 (921 days, return -21%) choosing and -1.76 seen; BANKNIFTY -0.13 choosing and +0.98 seen (only 113 seen trades, monthly expiries after weeklies ended Nov 2024); SENSEX -0.31 choosing and -1.26 seen. 3 points of slippage makes every all-days row worse. Win rates are 52 to 67% but the losses are large: worst trades -835 (SENSEX), -721 (BANKNIFTY), -239 (NIFTY) points.

Expiry days only: SENSEX choosing 54 days Sharpe 2.37 (win 93%, worst -835); seen 109 days Sharpe 0.62, -0.33 at 3 points slippage. BANKNIFTY choosing 196 days Sharpe 1.82; seen only 24 days. NIFTY choosing 196 days -1.01; seen 109 days 0.82, -3.36 at 3 points.

Reading: the close lands inside 1 SD about 71% of the time, as the 09:15 study found for the close, and the index touches a line before 15:30 about half of the days, so a sold strangle at the lines is hit often. Premium collected is small against those moves. Nothing here supports selling the lines on all days. The only positive rows are expiry days, which is the earlier straddle finding again on fewer days.

## The 1 SD strangle with a stop on the broken side (2026-12-30)

Asked by the owner. Code `engine/bias_sd_stop.py` (commit fb09491, committed before the run), Kaggle version 21, run once. Same trade as the section above, plus: when a 1 minute close of the index is beyond a line, that side's sold option is bought back at the open of the next minute (also shown: at the close of the trigger minute); the other side stays until 15:00. The owner's split: NIFTY and BANKNIFTY in sample 2022 to 2024, out of sample 2025 to 24 Dec 2026; SENSEX in sample to 31 Dec 2025, out of sample 2026. All of those days were already seen, so the out of sample rows are CONTAMINATED OOS. One rule, 3 markets, all days and expiry days.

All days, after costs (Sharpe, no stop -> with stop; trades; worst trade in points):

| Market | In sample | Out of sample (CONTAMINATED OOS) |
|---|---|---|
| NIFTY | -3.30 -> -3.88 (738; worst -212 -> -130) | -1.91 -> -3.65 (487; -239 -> -154) |
| BANKNIFTY | -0.51 -> -0.03 (715; -721 -> -277) | +1.36 -> -0.43 (102; -183 -> -153) |
| SENSEX | -0.15 -> +0.44 (516; -835 -> -351) | -2.36 -> -3.45 (239; -828 -> -509) |

A side is stopped on about a third of days (NIFTY in sample: call side 17% of days, put side 21%). The stop cuts the worst trade by 30 to 60%, but the win rate falls 6 to 10 points and the average trade is not positive in sample and out of sample together on any market. Expiry days: the stop does not help (SENSEX out of sample -0.58 -> -0.82, NIFTY +0.36 -> -2.36). The fill choice changes little (trigger close fill within 0.1 Sharpe), one minute later is no better, and 3 points of slippage makes every row worse. BANKNIFTY out of sample has only 102 trades (monthly expiries after the weeklies ended Nov 2024).

Reading: the stop removes the tail, as the owner expected, but breaks are often reversed, so selling both sides at the lines and cutting the broken side earns about the cost of the trade. No edge.
