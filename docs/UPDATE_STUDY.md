# Does a forecast updated every 5 minutes beat keeping the 09:15 number?

**Keeping the 9:15 number is easy to beat, and that is all this shows.** It passed the rule fixed before the run, but
a later, tougher test (below) found no proof that the formula does better than a simple rule that also looks at
today's move. It says how much movement is left today, not which way, and no trade was tested. Rules and code: `services/engine/engine/update_study.py`.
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

## The tougher test (added 23 December 2026)

A review pointed out that keeping the 9:15 number ignores today entirely. Two rivals that use today's move so far,
with no regression, were written down and committed before being run on real data: **Half** (the 9:15 number times the
average of 1 and "move so far against usual") and **Best** (the weight on that ratio chosen from earlier days only).
The formula had to pass the same rule against both. **It did not.**
Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51227166442

QLIKE, lower is better, on days all four have a number:

| Index | Days | 9:15 kept | Half | Best | Formula | Formula over Half: chance of luck | over Best |
| --- | --- | --- | --- | --- | --- | --- | --- |
| NIFTY | 901 | 0.263 | 0.221 | 0.216 | 0.214 | 6.8% | 27% |
| BANKNIFTY | 900 | 0.253 | 0.217 | 0.211 | 0.211 | 6.0% | 44% |
| SENSEX | 232 | 0.414 | 0.294 | 0.298 | 0.302 | rule is ahead | rule is ahead |

So what helps is knowing how far the day has already moved. The regression and India VIX in it are not shown to add to
that. The site still uses the formula, and says this beside it. These two rivals are two more comparisons on the same
days, so they are not fresh evidence for anything.

## Limits

- 09:30, 09:45 and 10:15 had been scored by the 9:15 study before these rules were written.
- No option prices: a hot day may already be in the premium.
- Nothing from 18 November 2024 on has been tested, so not the Tuesday expiry.
