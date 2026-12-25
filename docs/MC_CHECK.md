# Does the live simulation to the close come true?

**Failed on all three indices.** It does not beat the site's touch odds, its odds above 70% come true only about 61%
of the time, and its close bands are no better than a plain normal band. Rules and code:
`services/engine/engine/mc_check.py`, committed before the run. Agreed with the user on 25 December 2026.
Run once: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51810898329

## Result

Scored days: NIFTY 953, BANKNIFTY 953, SENSEX 284 (2021 to 14 November 2024). Brier, lower is better. Luck is after
Holm over all 12 tries.

| Try | NIFTY | BANKNIFTY | SENSEX |
| --- | --- | --- | --- |
| Touch within 60 min: simulation / site | 0.1811 / 0.1815, luck 100% | 0.1774 / 0.1778, luck 100% | 0.1845 / 0.1843 |
| Touch by 15:30: simulation / site | 0.1908 / 0.1908 | 0.1847 / 0.1842 | 0.1902 / 0.1911, luck 100% |
| Target before stop: simulation / past share | 0.1863 / 0.1917, luck under 0.01% | 0.1798 / 0.1877, luck under 0.01% | 0.1840 / 0.1850, luck 100% |
| Worst band of odds off by (touch 60 min, by 15:30, target first) | 9.9, 11.9, 10.5 points | 11.3, 11.8, 13.6 points | 11.9, 11.3, 6.1 points |
| Close inside the 90% band | 88.2% | 87.2% | 83.7% (fails) |
| Close inside the 50% band | 47.3% | 51.5% | 45.4% |
| Plain normal band, shown: 90% / 50% | 89.7% / 54.6% | 89.3% / 57.6% | 87.8% / 54.4% |
| 90% band against the plain band | worse, luck 100% | worse, luck 100% | worse, luck 100% |

- Every try fails the rule. Target before stop beats its rival clearly on NIFTY and BANKNIFTY, but that rival (the
  share of earlier days at the same price distances, ignoring how wild today is) was poorly calibrated itself, and the
  simulation's own odds miss the 5 point bar, so it does not pass either.
- Where the odds are off: about 7% said, 10 to 11% happened at the low end, and 72 to 73% said, about 60 to 63%
  happened at the high end, on all three questions. The middle bands are within 3 points.
- The close bands on NIFTY and BANKNIFTY hold within 5 points, but the plain band holds as well or better with the same
  variance, so the simulated shape adds nothing to them.

## What is checked

The Markets page's simulation to the close (`apps/web/src/lib/live/intraday.ts`), run on stored days by
`apps/web/scripts/mc-check.ts` with the page's own functions: 5 minute steps, 2,000 paths, seed 7, the 36 past
sessions ICICI gives at 5 minutes, and GARCH(1,1) on up to 1,500 daily closes before the day for the day's size.

Data: stored 1 minute spot NIFTY, BANKNIFTY and SENSEX, 09:15 to 15:30, up to 14 November 2024. Nothing from
15 November 2024 on is read. Scored from 1 January 2021, on days where every forecast has a number.

Asked at 09:20, 10:00, 11:00, 12:00, 13:00 and 14:00, from that minute's open:

| Question | Rival | Passes when |
| --- | --- | --- |
| Does price touch 0.5, 1 or 1.5 times the expected move, up and down, within 60 minutes? | The site's touch odds (`touch_odds.py`) | Lower Brier, ahead in both halves, no band of odds with 100 or more forecasts off by more than 5 points |
| The same, by 15:30 | The same | The same |
| With target and stop at two of those levels (9 pairs, both ways), is the target reached first by 15:30? | The share of earlier days where it was, at the same distances | The same |
| Does the close land inside the 5 to 95% and 25 to 75% bands? | Shown beside it: a plain normal band with the same variance | Each within 5 points of what it says, and the 90% band misses no more than twice as often as said |
| Is the 90% band tighter for the same coverage than the plain band (interval score)? | The plain band | Lower score, ahead in both halves |

Chances of luck are Newey West on daily averages, corrected with Holm's method over all 12 tries (4 per index).
A try passes under 5%.

## Limits fixed before the run

- The site's touch odds passed on NIFTY. BANKNIFTY and SENSEX get the same method on their own days, with India VIX.
- The target first rival rounds each level up to the next of 600 steps from 0.02% to 8%, about 1% apart.
- Missing minutes are flat at the last price, as in the earlier studies. ICICI would leave them out.
- Other bar sizes, crypto, option prices, costs and trades are not checked.
- Every scored day was read by earlier studies, so this tests a new model on reused days, not on fresh ones.
