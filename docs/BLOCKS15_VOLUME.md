# Does futures volume improve the fixed 15 minute ranges?

Asked on 28 December 2026. These rules were written and committed **before any run**. The live ranges
([BLOCKS15.md](BLOCKS15.md)) do not change unless you say so, whatever the result.

## What "better" means

A range's hit rate is set by design (70, 80, 90%): its width comes from how past blocks moved. A new input cannot
raise the hit rate. It can only make the range **narrower at the same hit rate**, by knowing earlier which blocks
will be busy.

## Models

All are fitted and counted on exactly the same days and blocks. Days with no stored futures volume are left out of
all of them.

| Name | Reads |
| --- | --- |
| Today's model | price so far, time of day, gap, yesterday's India VIX close (the live model, unchanged) |
| With volume | the same, plus index futures volume |
| With live VIX (only if you choose it) | today's model plus India VIX at the block start against yesterday's close |
| Time of day only | the usual size at that time (the floor) |

**Futures volume** is every stored expiry of that index added together, so a monthly roll does not look like a drop.
Only volume: no open interest, basis or signed flow. "Usual" is the mean of the 20 earlier days.

- 09:30 onwards: volume of the last 15 minutes against usual at that time, and volume of the day so far against usual
  (both as logs).
- 09:15: yesterday's whole day volume against usual. Nothing has traded yet.

**Live VIX**: log of the last VIX value before the block over yesterday's close. The 09:15 block is unchanged.

## Days

- Main test: days before 18 November 2024, each day fitted only on earlier days. These days have been read by many
  studies, so a pass here is not clean proof.
- Second check: Nifty, 10 July 2025 to 22 December 2026, fitted only on days before 18 November 2024. Already read by
  other studies, never with futures volume.
  [BLOCKS15.md](BLOCKS15.md)'s figures for these days were counted with India VIX stopped at 14 November 2024
  (`blocks15_study.py` read VIX only up to the held back date; the live panel reads each day's VIX). This run uses
  each day's VIX, as live, and prints the old way beside it.
- **Not read:** Nifty 18 November 2024 to 9 July 2025, Bank Nifty and Sensex from 18 November 2024. Their futures
  volume and prices are never fitted or counted.

## Pass rules (all of them)

Error is QLIKE of the predicted block size (lower is closer), averaged over each day's blocks.

1. Nifty, main test: lower error than today's model, chance of luck (one sided, Newey-West, 5 days) below **1%** if
   volume is tried alone, **0.5%** each if live VIX is tried too.
2. The gain is above zero in both halves of the days.
3. The gain is above zero on Bank Nifty and on Sensex.
4. Nifty's 80% whole-block range is on average at least **3% narrower** than today's, and its hit rate is within
   1 point of today's.
5. Nifty, second check: the error is still lower and the 80% hit rate still within 1 point of today's.

If any rule fails, the input is not added. No second parameter choice, window or input is tried afterwards under
these rules.

## Also reported, deciding nothing

The 09:15 block alone, the busiest and quietest fifth of blocks, 70 and 90%, and the number of days left out. Today's
model must come out close to the figures in BLOCKS15.md, or the run is checked before any result is read.

## Known before the run

- Futures volume, mixed with basis, open interest, live VIX changes and the other index, was tried on the size of the
  next 15 minutes and did not pass (chance of luck 5.9% on Nifty; [NEXT15_STUDY.md](NEXT15_STUDY.md), round 2).
- If volume passes, the live panel would also need ICICI's futures bars at each block. It reads only index bars now.

## Result (28 December 2026)

**Neither input passes. The live ranges are unchanged.** Run once:
https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/52250956650 (rules and code committed before it).
On all days, today's model came out as in BLOCKS15.md (80% whole block: Nifty 79.9%, Bank Nifty 79.8%, Sensex 80.5%).

Error of the block size (lower is closer), and the change from today's model:

| Days | Today | With volume | With live VIX | Time of day only |
| --- | --- | --- | --- | --- |
| Nifty, main (920) | 0.1856 | 0.1860 (0.2% worse; luck 64%) | 0.1853 (0.16% better; luck 8.0%) | 0.650 |
| Bank Nifty, main (920) | 0.2011 | 0.2029 (0.9% worse; luck 85%) | 0.2009 (0.12% better; luck 8.7%) | 0.712 |
| Nifty, newer (353) | 0.2047 | 0.2062 (0.75% worse; luck 96%) | 0.2040 (0.34% better; luck 0.04%) | 0.546 |

Nifty's 80% whole-block range, main days: today ±35.98 points (held 79.8%), with volume ±36.01 (79.9%), with live VIX
±35.95 (79.7%).

| Rule | Volume | Live VIX |
| --- | --- | --- |
| 1 beyond luck (below 0.5%) | fail | fail |
| 2 both halves | fail | pass |
| 3 Bank Nifty and Sensex | fail | fail (Sensex not checked) |
| 4 3% narrower | fail | fail |
| 5 newer days | fail | pass |

- **Sensex could not be checked:** no day before 18 November 2024 has enough stored futures volume (not looked into
  whether it is missing or thinly traded). The verdict does not depend on it.
- **Live VIX** adds a small gain with the same sign on every set of days. It may be real, but it moves Nifty's 80%
  range by about 0.03 points, so it is not worth a live feed.
- **Rule 4 was a poor measure.** Even today's model is hardly narrower on average than time of day alone (35.98
  against 36.07 points) although its error is far lower: a better model moves width to the busy blocks more than it
  lowers the average. The verdict stands without this rule (both inputs fail rule 1). A later test should not use it.
- **9:15 block:** its figures are in the run log; the error comparison for that block alone was lost to a bug (a
  division by zero on days with no block), since fixed. It decides nothing.
- Two more tries have now been made on these days.

