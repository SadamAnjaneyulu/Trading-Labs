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

Not run yet.
