# Selling the Nifty at the money put from 12:30 to 13:30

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
