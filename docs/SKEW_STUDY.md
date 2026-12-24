# Does Nifty's option skew say what happens next?

Ten tries, approved by the user on 24 December 2026 before any test day was read. The code is `services/engine/engine/skew_study.py`.

## Rules

**Skew** is (25 delta put volatility - 25 delta call volatility) / at the money volatility, read at 7 days to expiry (`engine/skew.py`). A reading uses each contract's last trade in the 5 minutes before it; stored history has no bid and ask. The forward comes from put-call parity, with a rate of 6.5%.

**Level** is the share of the previous 60 sessions' 15:15 readings that were lower than today's.

| Try | Skew figure | What happens next |
| --- | --- | --- |
| 1 | level at 15:15 | Nifty, 15:15 to 15:15 next session |
| 2 | level at 15:15 | next session's high less low |
| 3 | level at 15:15 | Nifty, 15:15 to 15:15 five sessions on |
| 4 to 6 | 15:15 less 9:20 | the same three |
| 7 | change in the last 30 minutes, at 10:00, 10:30 and so on to 14:30 | Nifty over the next 30 minutes |
| 8 | the same | size of that move |
| 9 | 9:45 less 9:20 | Nifty, 9:45 to 15:15 |
| 10 | 9:45 less 9:20 | high less low, 9:45 to 15:15 |

**Already known** is taken out of both sides first: the Nifty move already seen (its signed size, its size and its high less low) and at the money volatility. The move seen is the previous 15:15 to now for tries 1 to 6, the last 30 minutes for 7 and 8, and since the open for 9 and 10. Tries 1 to 6 also take out the spread of the last 5 sessions' returns; 7 and 8 the time of day.

**Link** is the rank correlation of what is left. **Luck** is from 10,000 shuffles of skew against outcome (blocks of 10 days for tries 1 to 6, whole days for 7 to 10), two sided, then corrected for 10 tries by Holm's method.

**Pass:** luck under 5% after the correction and the same sign in both halves of the test days. A pass must then repeat on the confirm days: same sign, luck under 5%. A direction result (1, 3, 4, 6, 7, 9) must also earn more than 13 points per trade, a futures round trip, or it is real but not tradeable.

## Days

| Use | Days |
| --- | --- |
| Test | 22 June 2023 to 13 November 2024 (the first 60 readings only fill the history) |
| Confirm, only for a pass | 14 November 2024 to 9 July 2025 |
| Not used | 10 July 2025 to 31 March 2026 (seen by earlier tests) |
| Locked | April 2026 on |

The test does not run if fewer than 80% of sessions have skew at both 9:20 and 15:15.

## Result

Not run yet.
