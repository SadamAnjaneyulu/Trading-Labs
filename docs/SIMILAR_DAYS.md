# Similar days

**Markets > Similar days**, Nifty 50 only. It answers "this has happened; what came next last time?" by counting stored days. It is not a tested edge and gives no signal.

## The case

Checks run at 09:15 and every 15 minutes to 15:15. Today's case comes from ICICI's one minute bars: the opening gap from the previous session's last traded price (the 15:30 print, not the official close), and the move since. It is shown only when the bars on the feed are today's, start at 09:15 and the previous session is complete. Otherwise, or to ask "what if", type the gap, time and move.

## Which past days count

| Choice | Options |
| --- | --- |
| Details for | percent (default), points, or multiples of the usual day (median high to low range of the 20 sessions before) |
| Match on | gap and move since the open (default), the last 15 minutes only, or the move since yesterday. At 09:15 it is always the gap |
| Ranges | today's value ± 0.05% for the gap and the last 15 minutes, ± 0.15% for the other moves. Points uses the same width at today's level; usual day uses ± 0.06 and ± 0.17. The ranges used are shown and can be typed over |

Days are taken at the same clock time. Days with fewer than 70 of the 75 five minute bars, no 09:15 bar, a previous session that stops before 15:25 or lies more than 6 days back are left out.

**Held back.** 18 November 2024 to 9 July 2025 is neither matched nor counted: those Nifty days are unseen and kept for the final exam. A lock of the user's that starts earlier moves the start earlier.

## What is shown

Percent and points are matched and shown side by side, since the same points were a bigger move when Nifty was lower. Moves are written in both. The detail below follows the one picked under "Details for".

- Share of matches that rose over the next 15 minutes, the next hour and to the close, beside the same share on all days at that time. Middle move and the range 8 in 10 ended in.
- A verdict: fewer than 30 matches is "too few"; an all days share inside the 95% interval of the matches is "no real difference".
- Middle path with the middle half shaded, furthest rise and fall, how often price came to yesterday's last price, the older and newer halves of history, and the latest ten matches.

## Limits

- Asking many questions will find some that differ by luck. Nothing here corrects for that. A pattern worth trading has to be written as a rule and tested.
- From 3 August 2026 NSE has a closing auction, so the last minutes of the day may behave differently after that date.
- Costs are not considered. The index itself cannot be bought.
- Stored days run only as far as the last download.

The maths is in `services/engine/engine/analogs.py`.
