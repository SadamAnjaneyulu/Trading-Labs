# Does a forecast updated every 5 minutes beat keeping the 09:15 number?

**Yes, by the rule fixed before the run.** It says how much movement is left today, not which way, and no trade
was tested. Rules and code: `services/engine/engine/update_study.py`.
Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51188274859
Report with chart: https://claude.ai/artifact/4XqbXgBNN6BSkm53QNi5j3

Data: 1 minute spot bars built into 5 minute bars, India VIX (Groww daily candles), up to 14 November 2024.
The held back days were not read. Error is QLIKE on the variance still to come, averaged over 69 times from 09:20
to 15:00; lower is better.

| Index | 09:15 kept | Updated | Days | Chance of luck | Days updated was closer |
| --- | --- | --- | --- | --- | --- |
| NIFTY | 0.264 | 0.213 | 921 | under 0.001% | 55% |
| BANKNIFTY | 0.253 | 0.210 | 920 | under 0.001% | 56% |
| SENSEX | 0.403 | 0.295 | 252 | 1.3% | 65% |

Ahead at 69, 68 and 69 of the 69 times. At 09:20 the gain is small and could be luck.

How much the rest of the day moved, against what 09:15 expected (1.00 = as expected):

| Reading | NIFTY | BANKNIFTY | SENSEX |
| --- | --- | --- | --- |
| Calmer | 0.83 | 0.85 | 0.81 |
| About as expected | 0.95 | 0.95 | 0.96 |
| Hotter | 1.15 | 1.13 | 1.33 |

## Limits

- 09:30, 09:45 and 10:15 had been scored by the 9:15 study before these rules were written.
- No option prices: a hot day may already be in the premium.
- Nothing from 18 November 2024 on has been tested, so not the Tuesday expiry.
