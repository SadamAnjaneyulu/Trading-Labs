# Does Nifty turn at the biggest open interest strikes?

**No sign of it** on the days tested. Price turned at these strikes no more often than at ordinary ones.

Code: `services/engine/engine/levels_study.py`. Run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51409880223

## Rules, agreed before the run

- Days: sessions from 10 July 2025 to 31 March 2026. The first only supplies closing open interest.
- Levels: the call strike above, and the put strike below, the 09:20 Nifty price with the most open interest on the
  nearest expiry, at the previous session's close.
- Touch: the first time Nifty reaches a level, from 09:20 up to 15:00.
- Turn: 30 points back before 30 points through. A one minute bar that does both is no turn. The touching minute can
  show a break but never a turn, because the order of prices inside it is unknown. Neither by the close is left out
  of the rate. 20 and 50 points are shown as well.
- Comparison: ordinary strikes at the same distances, drawn 1,000 times, then again with equally round strikes. The
  chance of luck is the share of draws that turned at least as often as the real levels.

## Result

174 sessions (11 July 2025 to 30 March 2026, 3 dropped for missing Nifty prices), 348 levels. Nifty reached only 41
of them (12%).

| Points | Touched | Turns | Breaks | Neither | Turned at levels | At ordinary strikes (95% of draws) | Luck | At equally round strikes (95% of draws) | Luck |
|---|---|---|---|---|---|---|---|---|---|
| 30 (the test) | 41 | 17 | 24 | 0 | 41% | 49% (36 to 62) | 88% | 48% (32 to 63) | 78% |
| 20 | 41 | 14 | 27 | 0 | 34% | 47% (33 to 59) | 96% | 43% (28 to 58) | 88% |
| 50 | 41 | 15 | 23 | 3 | 39% | 50% (36 to 64) | 93% | 42% (26 to 57) | 61% |

A luck figure near 100% means ordinary strikes turned price more often than the levels did. The levels are still
inside the ordinary range, so this is not evidence that they break more easily either.

## What it does not say

- 41 touches is small. A turn rate under about 62% could not have stood out, so a weak effect would be missed.
- Only one definition was tested: the single biggest strike on each side, from the previous close, first touch,
  inside one day. Open interest read during the day, changes in it, expiry days alone and gamma exposure were not.
- Trying those one after another on these same days would sooner or later produce a lucky winner.
- 21 March to 9 July 2025 is left unread, to confirm anything that does hold.
