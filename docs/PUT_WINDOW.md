# Two short windows of selling Nifty options

## Put, 12:30 to 13:30

`services/engine/engine/put_window_study.py`, run with `services/kaggle_jobs/put_window.py`.

## Rules, fixed before any result (2026-12-28)

| | |
| --- | --- |
| Days | Tuesday, Thursday and Friday, 1 January 2020 to 31 December 2024. Holidays are not moved |
| Trade | Sell the put at 12:30, buy it back at 13:30. No stop, no target |
| Strike | Nearest 50 to Nifty at 12:30 |
| Expiry | Nearest weekly, so an expiry day trades that day's contract |
| Fills | Open of the 12:30 and 13:30 minute, up to 2 minutes late, else the day is skipped and listed |
| Size | 65 units on Rs 2,00,000, no compounding |
| Costs | Zerodha's option charges as read on 23 December 2026, plus 1 point of slippage an order |

The range includes 19 sessions from 18 November 2024 that were held back for a final check. The user chose to read
them, so they are no longer unseen for Nifty.

## Result

Run once on 28 December 2026 on the stored data, in the private Kaggle notebook "Nifty put window test". 1,238
sessions, 740 of them on the chosen weekdays, all traded, none skipped. It loses.

| | Trades | Win % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All | 740 | 54.19 | 0.83 | -0.63 | -34.60 | 39.55 | 0.57 |
| Tue | 248 | 51.61 | 1.02 | 0.04 | 1.40 | 14.64 | 0.19 |
| Thu | 250 | 58.00 | 0.73 | -0.65 | -20.90 | 21.70 | 0.19 |
| Fri | 242 | 52.89 | 0.76 | -0.56 | -15.10 | 21.48 | 0.19 |
| 2020 | 149 | 57.72 | 0.95 | -0.21 | -2.15 | 12.22 | 0.57 |
| 2021 | 147 | 56.46 | 0.87 | -0.56 | -4.67 | 11.14 | 0.56 |
| 2022 | 149 | 48.99 | 0.83 | -0.79 | -7.96 | 9.71 | 0.57 |
| 2023 | 145 | 53.10 | 0.64 | -1.77 | -10.24 | 10.63 | 0.56 |
| 2024 | 150 | 54.67 | 0.84 | -0.55 | -9.58 | 17.03 | 0.57 |

### Why it loses

Points of premium a trade, from the same 740 trades:

| | Points |
| --- | --- |
| Before any cost (sold less bought back) | +1.49 (standard deviation 27.3, t = 1.49) |
| Slippage, both orders | -2.00 |
| Charges | -0.93 |
| After costs | -1.44 |

What is left before costs is too small to tell from chance, and costs are about twice its size. The median trade
makes 0.97 points after costs, but the worst five lose 110 to 205 points each.

### Limits

- Checked: every trade has strike within 25 of Nifty, and 739 of 740 filled at 12:30 and 13:30 exactly.
- Not checked: the trades were not priced a second time by separate code.
- No bid or ask is stored, so the 1 point of slippage is an assumption.
- Tuesday's 1.02 was found by splitting a losing result and is not an edge.

## Call and put, 15:15 to 15:30

Same file, run with `--close-straddle`. Asked for on 28 December 2026: sell the at the money call and put at 15:15
and buy both back at 15:30. What the ask did not say was carried over from the put test and fixed before the run:

- Every trading day, with Tuesday, Thursday and Friday also reported together. 2020 to 2024.
- One strike, the nearest 50 to Nifty at 15:15, on the nearest weekly expiry. No stop, no target.
- Sold at the open of 15:15. No minute starts at 15:30, so the buy back is the last trade of 15:29.
- 65 units a leg on Rs 2,00,000 with no compounding. Zerodha's charges on 4 orders and 1 point of slippage an order
  (never below a price of zero on a sale). Margin is not modelled.

One trade is the call and the put together. 1,238 sessions, 1,232 traded. Skipped: 2021-02-24 (no Nifty bar at
15:15) and 2023-09-14 (no option price at 15:15). It loses. A loss past 100% means one lot lost more than the
starting money.

| | Trades | Win % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| All | 1232 | 21.10 | 0.23 | -6.81 | -148.09 | 148.09 | 0.94 |
| Tue, Thu, Fri | 739 | 23.68 | 0.29 | -4.02 | -77.32 | 77.84 | 0.57 |
| Mon | 246 | 18.29 | 0.17 | -3.55 | -34.14 | 34.14 | 0.19 |
| Tue | 248 | 18.95 | 0.11 | -3.61 | -34.99 | 34.99 | 0.19 |
| Wed | 247 | 16.19 | 0.12 | -4.54 | -36.64 | 36.64 | 0.19 |
| Thu | 249 | 20.08 | 0.16 | -3.92 | -32.26 | 32.26 | 0.19 |
| Fri | 242 | 32.23 | 0.68 | -0.68 | -10.07 | 14.88 | 0.19 |
| 2020 | 250 | 21.60 | 0.35 | -3.74 | -26.20 | 26.20 | 0.95 |
| 2021 | 246 | 18.70 | 0.17 | -10.09 | -31.68 | 31.76 | 0.94 |
| 2022 | 247 | 31.58 | 0.30 | -6.89 | -26.33 | 26.68 | 0.95 |
| 2023 | 244 | 9.84 | 0.08 | -14.86 | -37.00 | 38.04 | 0.94 |
| 2024 | 245 | 23.67 | 0.24 | -6.93 | -26.88 | 27.07 | 0.94 |

### Why it loses

| Points a trade | |
| --- | --- |
| Before any cost (sold less bought back) | +2.06 (t = 8.64; median premium sold 157) |
| Slippage, 4 orders | -3.93 |
| Charges, 4 orders | -1.83 |
| After costs | -3.70 |

- Unlike the put test, the gain before costs is not noise: it is positive on every weekday (Friday largest, 4.79),
  64% of trades gain, and it is 1.99 with the best and worst 10 trades removed. It is about a third of the costs.
- At one lot most of the charges are the flat Rs 20 an order. At ten lots the same charges are about 0.52 points,
  which leaves room for about 0.38 points of slippage an order before the average trade loses. This is worked out
  from the average, not run as a separate test, and no bid or ask is stored to say what slippage really is.
- Checked: all 1,232 trades were sold at 15:15 and closed on the last trade, strike within 25 of Nifty.
- Not checked: the trades were not priced a second time by separate code.
