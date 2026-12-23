# Honesty pack

Four checks that ask whether a backtest result is real or an artifact of how it was measured. The ideas come from Sahil Talwar's nifty-options-research write up; the code is this engine's own (`services/engine/engine/honesty.py`, `engine/expiry.py`).

Run it on one frozen version, after discovery and before `run_checks` opens the held back days. It reads only the sessions up to `is_end`, so it never uses up the held back days.

| Check | What it does | What a bad sign looks like |
| --- | --- | --- |
| Fill stress | Runs the version again with every stop touched inside a bar filled at the open of the next bar, not at the stop price. A bar that opens through the stop fills at that open either way. With intraday on, a stop in the last bar of a session fills at that bar's close. | Return kept well below 100%: the edge lives in the fill assumption. Sahil's case: 41.5 lakh with fills at the trigger price, 23.9 lakh at the next open |
| Era split with a random rule | Cuts the in sample days at `confirm_start` into a development era and a confirmation era. Each era gets the seven metrics and a t stat of trade P&L. A random rule with the same number of trades, the same sides, the same bars held and the same kind of exit fill in each era (entry at a random bar's open, exit at the open or the close of the bar the real trade left on, as the real one filled, same costs) runs `runs` times through the same split. A position held across `confirm_start` is marked at the last development close, so development counts the move up to there and confirmation the rest, and no random holding crosses the cut. | Strong in development, gone in confirmation; or the confirmation era does no better than the random rule. Passes only when both eras are positive and the random rule did as well in the confirmation era in fewer than `alpha` of runs |
| Month by month | P&L and win rate per calendar month, share of positive months, longest run of losing months. Months with no trades show 0 trades and break a run. | Rich on average, uneven month to month |
| Expiry eras | For NIFTY and SENSEX series, which expiry eras the days cover, and a warning when the expiry weekday changes inside them. | A study that calls a fixed weekday "expiry day" across eras with different weekdays. The engine's `POST /research/expiry-audit` refuses it |

`confirm_start` is the user's choice, like `is_end`. `alpha` is 0.05 when left out and `runs` 200. The random rule's seed is fixed (0 when left out), so a run repeats exactly.

## Expiry eras

| Index | Era | Weekly expiry | Monthly expiry |
| --- | --- | --- | --- |
| NIFTY | 2020 (start of the lake) to 31 Aug 2025 | Thursday | Last Thursday |
| NIFTY | From 1 Sep 2025 | Tuesday | Last Tuesday |
| SENSEX | 15 May 2023 to 31 Dec 2024 | Friday | Last Friday |
| SENSEX | 1 Jan 2025 to 31 Aug 2025 | Tuesday | Last Tuesday |
| SENSEX | From 1 Sep 2025 | Thursday | Last Thursday |

A rule applies to contracts expiring on or after its first date. When the expiry day is not a session in the data, the expiry moves to the session before it in the same week; such moves are listed, because the data alone cannot tell a holiday from a gap.

Sources, read 23 Dec 2026: Zerodha's bulletin of 2 Dec 2024 on BSE's revision from 1 Jan 2025, and Business Today of 18 Jun 2025 on the NSE and BSE changes from 1 Sep 2025. The Sensex relaunch is reported for May 2023; the day, 15 May, was not checked against BSE's circular. Dates before 2020 for NIFTY are not listed and are reported as not covered. Bank Nifty, Finnifty and Bankex changed on other dates and are not listed.

## Not built yet

The expiry audit is an engine endpoint and part of `honesty_checks`, not yet a research tool of its own: the in app agent's tool list has no room for another tool until the agent loop step reworks it.


Sahil's mirror split for option spreads (P&L split into a symmetric part and a directional part) needs option prices on a mirrored path, which the engine does not have. It is left for the GEX and options step.
