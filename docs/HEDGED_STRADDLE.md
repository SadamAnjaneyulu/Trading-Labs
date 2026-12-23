# A weekly Nifty straddle, sold and then hedged

**On July 2025 to March 2026 the seller lost all three ways, and hedging more often lost more.** This describes past
weeks. No rule was chosen or tuned. Code and rules: `services/engine/engine/hedged_straddle.py`.
Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51397045605

37 weekly expiries, 17 July 2025 to 30 March 2026. Sell the at the money call and put at 09:20 on the first session
after the previous expiry, buy back at 15:15 on expiry day. One week was dropped for missing Nifty prices and the first
for starting before the stored days.

The first run (51395205968) started the hedge a minute after the sale and could carry an older option price into the
next morning. A review caught both and they were fixed after that result had been seen. The figures below are the
corrected ones; the verdict did not change.

Points a straddle, after charges and 1 point of slippage a unit on each option leg and hedge trade:

| | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a week | Hedge cost a week |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Not hedged | 37 | 54% | 0.93 | -0.21 | -204 | 1,201 | 1 | 0 |
| Hedged once a day | 37 | 59% | 0.53 | -1.45 | -1,172 | 1,822 | 1 | 16 |
| Hedged every 30 minutes | 37 | 38% | 0.22 | -2.79 | -1,811 | 2,069 | 1 | 55 |

- Implied volatility at the sale averaged 11.7% and the week then moved at 10.6%. Implied was higher in 26 of the 37
  weeks. The gap to earn was small on these weeks.
- Over 37 weeks the 30 minute hedge cost about 2,040 points, more than its whole loss.
- Sharpe is annualised from weekly results (times the square root of 52).

## Limits

- 37 weeks is a small sample. The unhedged result cannot be told apart from zero.
- Charges are 23 December 2026 rates. Futures and option STT were lower during these weeks, so trading then cost less.
- Index prices stand in for the future's, so basis is left out. Any fraction of a lot is assumed tradeable.
- Fills at minute prices. Margin and its cost are not counted.
- These days were already used by the straddle test (`docs/STRADDLE_STUDY.md`). Neither report is independent
  evidence for a rule made later.
- Sessions from 1 April 2026 were not read.
