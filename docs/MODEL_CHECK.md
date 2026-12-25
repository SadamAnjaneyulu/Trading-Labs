# Do the untested model views on Markets come true?

**Result: not run yet.** The rules below were committed before any run on real data.

Rules and code: `services/engine/engine/model_check.py`. Run from Actions, "Markets model views, outcome check".
It changes no view; it only reads stored bars.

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
