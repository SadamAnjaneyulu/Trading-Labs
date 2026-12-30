# How intraday behaviour changed, 2025-26 against 2023-24

NIFTY, BANKNIFTY, SENSEX, ES and NQ, up to 24 December 2026 (ES and NQ to the 23rd). A description of the past, not
a test of a trading rule.

Run: GitHub Actions, workflow "Instrument profile", study `market_shift`
(`services/engine/engine/market_shift.py`, where every measure is defined). The figures here are from run
52805868832 on commit f90fb02. The log holds percentages and ratios only.

## Findings

| Market | First 30 min, share of day's range | Average range | Average overnight gap |
| --- | --- | --- | --- |
| NIFTY | 50.6 → 53.3% (p 0.04) | 0.90 → 0.93% | 0.29 → 0.35% |
| BANKNIFTY | 52.5 → 56.9% (p 0.006) | 1.19 → 1.12% | 0.34 → 0.39% |
| SENSEX | 51.0 → 53.6% (p 0.05) | 0.91 → 0.95% | 0.30 → 0.38% |
| ES | 37.7 → 43.7% (p 0.001 or less) | 0.99 → 1.12% | 0.37 → 0.46% |
| NQ | 45.1 → 50.8% (p 0.001) | 1.38 → 1.53% | 0.50 → 0.69% (p 0.01) |

- Average range did not change by more than chance (p 0.3 or higher).
- The 30 minute over 5 minute variance ratio is close to 1 in both periods, and no weekday differs beyond chance.
- No weekday's range differs beyond chance. NIFTY and SENSEX Wednesdays end closest to the open (p 0.01), one of 45
  weekday comparisons, so a lead only.
- Rank correlation of a day's range with its last 20 days' average rose from 0.28-0.32 to 0.42-0.50. For direction it
  stayed near 0 (-0.09 to 0.01).
- Last 60 sessions: average range at the 88th to 95th percentile of all 60 session runs since 2023.

## Limits

- 1 minute prices only: spreads, order book depth and order flow are not measured.
- India uses 09:15 to 15:15: from 3 August to 4 December 2026 the index stood still after 15:15 in the closing auction.
- Every day here has now been looked at. An idea taken from these figures needs days after 24 December 2026.
- What caused any change was not tested.
