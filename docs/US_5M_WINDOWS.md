# ES and NQ: every 5 minute window, long

Run on 28 December 2026. The Time windows page (`services/engine/engine/window_study.py`, docs/TIME_WINDOWS.md) runs the same study and gave the same figure in all 11,232 cells on the stored data.

## Rules

- Buy at the open of each 5 minute window from 09:30 to 16:00 New York time (78 windows) and sell at its end.
- One contract, long only, no stop or target. Front contract as traded, 1 minute bars.
- 28 December 2021 to 27 December 2024, 755 sessions. NYSE holidays left out, and after 13:00 on half days.
- Costs: $5.14 a round trip and 2 ticks slippage each fill (`apps/web/src/lib/baseCosts.ts`).
- Trade counts, win rates and returns were recomputed by a second method: no differences.

## Result

After costs, across all days: ES made money in 0 of 78 windows, NQ in 5 of 78.
By weekday: 5 of 390 ES and 83 of 390 NQ window-day pairs made money.

Best after costs:

| Window (New York) | Trades | Win | PF | Sharpe | Return | Max DD | Trades/day |
|---|---|---|---|---|---|---|---|
| NQ Monday 15:55-16:00 | 136 | 59.6% | 2.02 | 3.99 | 4.57% | 1.18% | 1.0 |
| NQ Monday 13:05-13:10 | 136 | 56.6% | 1.84 | 3.54 | 2.53% | 0.71% | 1.0 |
| NQ Thursday 10:10-10:15 | 153 | 52.3% | 1.54 | 2.54 | 4.44% | 0.78% | 1.0 |
| ES Monday 15:55-16:00 | 136 | 53.7% | 1.33 | 1.70 | 1.72% | 1.69% | 1.0 |

## What this does not show

390 window-day pairs were searched per market. A rough check (independent normal draws) puts the best before-cost
result only a little above what luck alone gives, and ES and NQ move together, so one does not confirm the other.
These are candidates to test on days this study did not use, not an edge.
