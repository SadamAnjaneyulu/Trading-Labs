# The Triple EMA crossover on five index markets

`services/engine/engine/ema_study.py`, run with the "Triple EMA study" workflow.

The rules are D. Borole's, "A Triple EMA Trend Following Strategy on the NIFTY 50 Index" (preprint, 3 December 2026).
The paper reports results before costs, on the index, on the days the rules were built on (2015 to 15 May 2026).

## Rules, fixed before any result (30 December 2026)

| | |
| --- | --- |
| Markets | Nifty, Bank Nifty, Sensex, ES, NQ. Signal bars of 60 and 15 minutes: ten tests, all reported |
| Signal | Long when 2 x EMA5(close) - EMA5(EMA5(close)) crosses above the 3 bar average of EMA3(open) and the close is above EMA5(close). Short is the mirror |
| Orders | Open of the first 1 minute bar after the signal bar closes. An opposite signal reverses. Target 2% of the entry price. No stop. Held overnight |
| India | 09:15 to 15:30. On the index before costs, then on the near month future after costs, moved to the next month at 15:20 on expiry day |
| ES, NQ | Nearly 24 hours (17:00 to 16:00 Chicago), bars counted from 17:00, back-adjusted front contract |
| Costs | India: today's futures charges, Rs 20 an order, 1 point of slippage an order. ES, NQ: $5.14 a round trip, 0.5 point a fill. Both also with doubled slippage |
| Size | Position equals the account, no leverage, no compounding. The paper adds lots as money grows |
| Days | 2020 to 24 December 2026, or from the first stored day. Days after 15 May 2026, which the paper never saw, are shown apart |

Every day in this range had already been seen by earlier studies. Days after 24 December 2026 are not read.
