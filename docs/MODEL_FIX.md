# Can the failed Markets views be fixed?

**Result: no fix passed every mark on the newer days, so the held back window stays unread.** One part did hold: HAR
on intraday moves beat one flat volatility on all three indices. It still did not beat a plain 20 day average.

Rules, causes and fixes: `services/engine/engine/model_fix.py`, committed before each run.
Dev run (days already read, 1 Jul 2021 to 14 Nov 2024): https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51822061541
Newer days run (10 Jul 2025 to 30 Mar 2026, once): https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51823404530

## Research ledger

| | |
| --- | --- |
| Hypothesis | Each failure has one structural cause; fixing that cause makes the view's claim true |
| Variants | 2 for the size views (GARCH, HAR), picked on dev days by a fixed rule (lower QLIKE, NIFTY and BANKNIFTY pooled): HAR. 1 for every other view |
| Skill tries on newer days | 26, Holm's correction over all of them. The run's own count left out the two touch tries by a naming slip; the correction was redone over all 26 from the run's output, and no verdict changed |
| Held back window | 18 Nov 2024 to 9 Jul 2025 was read as inputs only (fits and past averages). Nothing on those days was scored or printed. Not scored, since no fix passed |
| Not read | 1 Apr 2026 on, which earlier studies keep sealed |

## Causes found (dev days)

| Cause | Evidence, NIFTY / BANKNIFTY / SENSEX |
| --- | --- |
| Fat tails | Excess kurtosis of standardized moves 2.6 / 3.9 / 4.0; 73% / 77% / 70% inside 1 sigma against 68%, 96% / 96% / 93% inside 2 sigma |
| Stale window | The tab's window was 1.43 / 1.53 / 1.03 times as wide as the next 20 days, the live window 1.79 / 1.89 / 1.03 (2020 is still in it) |
| Daily closes only | HAR on 5 minute moves plus the gap had lower QLIKE than GARCH: 1.43 against 1.48 (NIFTY), 1.576 against 1.584 (BANKNIFTY) |
| Overnight gaps | 35% of NIFTY's variance arrives at the open (39% on the newer days), with no path to touch a level |
| Small samples | Similar days' matched share sits 6.1 points from the all days share; sampling error alone gives 6.1 |

## Newer days, fixed against current

| View | Current | Fixed | Verdict |
| --- | --- | --- | --- |
| 1 Next session band, 2 in 3 | 75% / 79% / 75% | 56% / 61% / 61% | FAIL, now too narrow |
| 1 Next session band, 19 in 20 | 97% / 96% / 96% | 94% / 94% / 95% | NIFTY fails a half |
| 1 and 4 Beats flat volatility | 2 of 3 | 3 of 3, luck under 1% after correction | holds |
| 1 and 4 Beats 20 day average | 0 of 3 | 0 of 3 | FAIL |
| 2 High or calm | no | no (luck 78% to 90% after correction) | FAIL |
| 3 Path ahead, 5 sessions, 2 in 3 | 82% / 81% / 71% | 69% / 68% / 70% | holds |
| 3 Path ahead, 20 sessions, 2 in 3 | 89% / 82% / 81% | 69% / 61% / 76%, halves apart | FAIL |
| 5 Monte Carlo tab, rescaled draws | too wide | NIFTY 5 sessions close (91% in the 9 in 10 band), the rest too wide | FAIL |
| 6 Live paths, rescaled | too wide | closer (NIFTY 9 in 10 band 90% to 93%), middle half 46% to 66% | FAIL |
| 7 Touch odds, one day | worst tenth off 9.1 points | 7.6 points, Brier 0.1670 against 0.1687, luck 53% after correction | FAIL |
| 7 Touch odds, by expiry | off 5.6 points | off 9.3 points, no Brier gain | FAIL |
| 8 Similar days, shrunk | worse than all days | equal to all days (the data give the match almost no weight) | FAIL, no signal to recover |

## Reading it

- The newer days are short (167 to 175 days) and their first half was very calm: every band held 97% to 100% there.
  Requiring both halves to pass is hard on a split like that, and that is the rule that was fixed.
- The fat tail fix overcorrected on the newer days. The quantiles came from the 500 earlier days, which ran wilder.
- Similar days has nothing to recover: the matches differ from all days by about what chance alone gives.
- HAR's gain over flat volatility is real on these days. "Usual move" would be better taken from HAR than from GARCH,
  but neither beats the 20 day average.
