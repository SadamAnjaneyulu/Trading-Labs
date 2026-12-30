# Buying Nifty overnight: options against futures

`services/engine/engine/overnight_study.py`, run with the "Overnight study" workflow.

The idea is A. Yadav, "Overnight Returns" (SSRN 7808202). The paper measures close to open on the index, which cannot
be bought. This trades 15:20 to the next morning on things that can.

## Rules, fixed before any result (30 December 2026)

| | |
| --- | --- |
| Nights | Every trading day and the one after it, 1 January 2020 to 24 December 2026 |
| Buy | 15:20 |
| Sell | Next trading day at 09:20. 09:16 and 09:30 are reported beside it |
| Options | Buy the call and sell the put at the strike nearest Nifty at 15:20, nearest expiry after the exit day |
| Futures | Near month |
| Fills | Open of that minute, up to 2 minutes late, else the night is skipped and listed |
| Size | 65 units on Rs 2,00,000, no compounding. Return and drawdown are against that money |
| Costs | Zerodha's charges as read on 30 December 2026, Rs 20 an order, used for every year |
| Slippage | 0.5 point an option order and 1 point a futures order, then each doubled |

Every day in this range had already been seen by earlier studies, so no result here is out of sample evidence. Days
after 24 December 2026 are not read.
