# Can the 9:15 move forecast pick days to sell or buy a Nifty straddle?

**No. Neither side passed.** Rules and code: `services/engine/engine/straddle_study.py`, committed and approved
before any option price was read. Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51386521625

Data: 176 sessions, 10 July 2025 to 31 March 2026, none dropped for missing prices. The first 20 only rank, so 156
could give a signal. Trade: at the money straddle of the nearest expiry, in at 9:20, out at 15:15, no stop, one lot.

Points a straddle, after charges and 1 point of slippage a leg each way:

| | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Sell on the signal | 71 | 52% | 0.87 | -0.50 | -255 | 742 | 0.46 |
| Sell every day | 156 | 53% | 0.82 | -1.06 | -650 | 966 | 1.00 |
| Buy on the signal | 41 | 39% | 0.74 | -0.94 | -232 | 297 | 0.26 |
| Buy every day | 156 | 33% | 0.70 | -2.01 | -1,226 | 1,761 | 1.00 |

- The chosen days lost less than every day, but not beyond luck: random picks did as well 46 times in 100 (sell)
  and 40 times in 100 (buy). Both lost money.
- With no slippage (charges still paid), selling every day made -26 points in all and selling on the signal +29.
  So on these days the straddle's intraday decay barely covered charges.
- With 2 points of slippage everything lost more.
- The rival, the last 5 days' realised variance in place of the forecast, failed too.

## Limits

- 156 days is a small sample, so a small edge could be missed.
- One entry and exit time, no stop or wings. None of these may now be tuned on these days.
- The forecast was fitted when expiry was Thursday. Expiry is now Tuesday.
- The option's variance is read with a rough formula and weekdays to expiry, holidays counted.
- Fills at minute prices. Margin and its cost are not counted.
- Sessions from 1 April 2026 were not read and stay unread.
