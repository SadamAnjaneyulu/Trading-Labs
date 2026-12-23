# Morning forecast study: what a trader can be told at 09:15

Question: at 09:15, will Nifty trend or stay in a range, and how far can it go? Code and rules:
`services/engine/engine/day_study.py`, committed before the first run. Final run on real data:
https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51179084595
Report with charts: https://claude.ai/artifact/APRCiQwwwUWEY9W9hjuCdU

Data: stored 1 minute spot bars built into 5 minute bars, India VIX (Groww daily candles), January 2020 to
14 November 2024. The held back days (from 18 November 2024) were not read.

A code review after the first run (51177340880) found two ways a missing minute could move a later price into an
earlier forecast. Both are fixed. One NIFTY session had a gap, and no number below changed.

## Result

| Question | NIFTY result |
| --- | --- |
| How far can it go (1 and 2 SD levels) | Works. Stated and actual frequencies are close. |
| Trend day or range day | Does not work at 09:15, 09:30, 09:45 or 10:15. No call passed on any index. |
| Calm, normal or wild | Shifts the odds: moves over 1% on 6%, 12% and 23% of days. |

Forecast error at 09:15 (QLIKE, lower is better): this forecast 0.179, India VIX alone 0.206, same as yesterday
0.226, last month's average 0.260. Bank Nifty 0.161 against 0.210, 0.209, 0.240. Sensex (192 scored days)
0.329 against 0.358, 0.369, 0.515; the gap to "yesterday" could be luck there.

Levels at 09:15 (stated / happened): close within 1 SD 73/71%, within 2 SD 95/95%, high +1 SD 16/19%,
high +2 SD 1.8/2.3%, low -1 SD 33/33%, low -2 SD 8.6/8.7%.

Trend calls, ranking score (AUC, 0.5 is a coin toss): NIFTY 0.53 at 09:15, 0.56 at 10:15 for the whole day,
0.50 at 10:15 for the rest of the day.

## Limits

- No option profit or loss: that needs option prices through the day.
- Calm days also have cheaper premium, so "calm" alone is not a reason to sell. The first comparison with VIX
  shows a small difference that was not tested for luck.
- Trend calls used past days, the gap, India VIX, the weekday and the first bars only.
- Tries so far: 8 trend calls on each of 3 indices.

## The 9:15 card (Markets, Next day, Nifty)

Enter today's open. It shows 1 and 2 SD levels, how often each was reached before, and calm, normal or wild.
No trend or range call. Code: `services/engine/engine/morning.py`.

- Fitted and counted only on days before today and before any held back date. Newer days are read as inputs only:
  yesterday's move, the last week and month, India VIX and the last close.
- Needs India VIX stored as `nse/INDIAVIX` 1 minute bars. Without it the card says so and shows nothing.
- Nothing downloads new days on a schedule. The card shows the date its data ends and warns when it is old.
- The forecast learned a Thursday effect. Nifty's weekly expiry moved to Tuesday from September 2025.

Run once on real data on 22 December 2026
(https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51182046814), with the last close standing in for the
open and India VIX from Groww daily candles because it was not yet stored: 1,021 days counted from 24 September 2020
to 14 November 2024. The close stayed within 1 SD on 72% and within 2 SD on 95% of them (the study: 71% and 95%).
The card counts more days than the study's 861 because it needs less warm up.

## During the day

Under the card, "Read today so far" gives how much is left to move at each 5 minute close from 9:20 to 15:00, from
today's ICICI bars, using the forecast in `docs/UPDATE_STUDY.md`. It beat keeping the 09:15 number, but was not shown to beat a simple rule that also uses today's move. It needs an ICICI login and the stored
days up to yesterday. Never tried against a live ICICI session.
The engine was run once on real stored bars (https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51189478549),
with 21 December 2026 standing in for today: readings at 10:15, 12:15 and 15:00 came out, each counted over 921 days.
