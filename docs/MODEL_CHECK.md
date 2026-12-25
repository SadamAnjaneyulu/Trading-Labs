# Do the untested model views on Markets come true?

**Result: only the Day view IV ranges passed every mark.** Option prices sized moves better than GARCH, GARCH beat
one flat volatility but not a plain 20 day average, the Monte Carlo bands were too wide, and Similar days did worse
than the plain all days share.

Run once, 25 December 2026: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51816668960
Rules and code: `services/engine/engine/model_check.py`, committed before the run. It changes no view; it only reads
stored bars. 30 skill tries were marked (one had too few days), so Holm's correction is over 30.

## Result

| View | NIFTY | BANKNIFTY | SENSEX |
| --- | --- | --- | --- |
| 1 GARCH tab, next session | FAIL | FAIL | FAIL |
| 2 GARCH tab, high or calm | FAIL | FAIL | FAIL |
| 3 GARCH tab, path ahead | FAIL | FAIL | FAIL |
| 4 GARCH live, tomorrow's usual move | FAIL | FAIL | FAIL |
| 5 Monte Carlo tab | FAIL | FAIL | FAIL |
| 6 Monte Carlo live paths | FAIL | FAIL | FAIL |
| 7 Option odds | FAIL | | |
| 7 Day view IV ranges | **pass** | | |
| 8 Similar days | FAIL | | |

SENSEX is stored from September 2022, so it has 286 scored days against 957 for the other two.

## What the numbers say

- **GARCH, next session (tab and live).** The 2 sigma band held (95.6% NIFTY, 95.8% BANKNIFTY against 95.4%). The
  1 sigma band held too often (73% and 77% against 68%, 76% and 78% live): moves are mostly small with rare big
  ones, so "2 days in 3" is wrong. It beat one flat volatility clearly, but not the average of the last 20 sessions
  after the correction (NIFTY luck 77%, BANKNIFTY 20%). SENSEX's short history gives the opposite pattern.
- **High or calm.** High days moved about twice as much as calm days (ratio 2.1 NIFTY, 2.0 BANKNIFTY), ahead in both
  halves, but luck after the correction is 32% and 100%.
- **Path ahead, 5 and 20 sessions.** The 1 sigma band held 72% to 75% on NIFTY and BANKNIFTY, and no horizon beat the
  20 day average after the correction.
- **Monte Carlo tab.** Shuffled days and blocks of 5 were too wide on NIFTY and BANKNIFTY (the 8 in 10 band held 86%
  to 93%). GARCH with past shocks came closest: 8 in 10 held 80% and 81% on NIFTY and 80% on BANKNIFTY at 5 sessions,
  but its middle half held 45% to 47% on NIFTY.
- **Monte Carlo live paths.** Far too wide on NIFTY and BANKNIFTY: after 20 sessions the 9 in 10 band held 98.6% and
  99.8%. Its 1,430 day window still holds the 2020 crash.
- **Option odds (NIFTY, 952 days).** Finish odds held (worst tenth off by 1.8 and 1.1 points). Touch odds said 5 to 8
  points too much (65% said, 58% happened). All four beat the same odds on GARCH volatility, luck under 1% after the
  correction.
- **Day view IV ranges.** 65% inside 1 sigma and 93% inside 2 sigma by the next 09:20, both halves within 5 points.
  GARCH's one day line held 72%.
- **Similar days (NIFTY, 594 days with 30 or more matches).** The matched share was further from what happened than
  the all days share at every horizon, also on the asks the page flags as different. Its 8 in 10 range held 82% to
  85%.

## What is checked

| View | Claim checked | Pass marks |
| --- | --- | --- |
| 1 GARCH tab, next session | inside 1 sigma on 2 days in 3, inside 2 sigma on 19 in 20 | coverage; beats last 20 days' average and one flat volatility on QLIKE |
| 2 GARCH tab, high or calm | high days move more than calm days | luck test |
| 3 GARCH tab, path ahead | the usual move over 5 and 20 sessions | 1 sigma coverage; beats last 20 days' average |
| 4 GARCH live, tomorrow's usual move | as view 1, fitted on ICICI's 1,430 day window | as view 1 |
| 5 Monte Carlo tab, four methods | 5 to 95, 10 to 90 and 25 to 75 bands at 5 and 20 sessions | coverage only |
| 6 Monte Carlo live paths | 5 to 95 and 25 to 75 after 1, 5, 10 and 20 sessions | coverage only |
| 7 Option odds and Day view IV ranges (Nifty) | touch and finish odds, one day and by expiry; IV ranges at 1 and 2 sigma | calibration by tenths; beats the same odds on GARCH volatility (Brier) |
| 8 Similar days (Nifty) | share of matches that rose, next 15 minutes, hour and close; 8 in 10 range | beats the all days share (Brier); range coverage |

**Coverage** passes within 5 points of what is said, on all days and in each half (2 sigma and 5 to 95: the miss rate
may also not be more than twice what is said). **Skill** passes when ahead overall and in both halves with luck
under 5% after Holm's correction over all 31 skill tries.

## Days

Stored 1 minute NIFTY, BANKNIFTY and SENSEX, read 1 Jan 2020 to 14 Nov 2024, scored from 1 Jan 2021. Nifty option
bars (last trades) for expiries up to 14 Nov 2024. The held back window from 18 Nov 2024 is not read. Every scored day
was read by earlier studies, so these are untuned models on reused days.

## Not checked

- Heston: its fit gate needs bid and ask, and stored option bars are last trades only.
- Next session: it scores itself, walking forward, on its own page.
- Trade replays on a run's page: they measure luck in a trade list, not a forecast.
