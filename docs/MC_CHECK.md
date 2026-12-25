# Does the live simulation to the close come true?

**Not run yet.** Rules and code: `services/engine/engine/mc_check.py`, committed before any run on real data.
Agreed with the user on 25 December 2026.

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
