# Do FII, DII, Pro and Client positions lead the next session?

**No lead passed.** None of the 109 tries beat the simple rivals by more than luck after counting every try. Nothing
was carried to newer days, so 10 July 2025 onward was not read.

Rules and code: `services/engine/engine/participant_study.py`, committed before the run.
Run 51832720038, 25 December 2026; the same run printed in full: 51833381890 (no rule changed).

## What was tested

- NSE participant wise open interest and volume, 26 Dec 2014 to 14 Nov 2024 (2,450 days, reused: nse_ml_study.py read
  them). All index contracts together; NSE's files do not split Nifty from Bank Nifty, and hold no BSE contracts.
- Seven leads: FII futures position, FII futures flow, Client futures, Pro futures, DII futures, option positioning
  (FII and Client call and put changes), activity (volume shares and option volume surge). Plus all of them in a line
  and in boosted trees, and the 15 inputs of the next day ML model (nse_ml_study.py), refitted the same way.
- Four questions, asked the evening of day t: next open to close up, gap up, up over five days, size of next day.
- Scored 2018 to Nov 2024 (about 1,650 days per try), walk forward, refit every 20 days.
- Pass needed a 5% chance after Holm over 116 tries (109 here plus 7 earlier on these files).
- Sensex: only 535 stored days before Nov 2024, under the 750 needed to start. Not scored.
- FII and DII cash buying and selling: NSE keeps no history of it on its own site. Not testable.

## Direction: how often right

"Usual side" is always calling the more common answer.

| Question | Index | Best try | Right | Usual side | Log loss gain over past share | Chance (raw) |
|---|---|---|---|---|---:|---:|
| Open to close | NIFTY | Client futures | 53.6% | 52.4% | +0.0007 | 32% |
| Open to close | NIFTY | ML model | 52.7% | 52.2% | -0.0052 | 87% |
| Open to close | BANKNIFTY | Client futures | 53.4% | 50.7% | +0.0016 | 16% |
| Gap | NIFTY | every try | 55 to 58% | 58.0% | all below zero | |
| Gap | BANKNIFTY | Option positioning | 55.6% | 55.5% | +0.0046 | 4.6% |
| Five days | both | every try | 50 to 56% | 53 to 56% | all below zero | |

Every combined model (ALL line, ALL trees, ML model) did worse than the past share on every direction question.

## Size of next day

Error share of the plain range model (below 1 is better).

| Index | Try | Error share | Both halves better | Chance (raw) | After correction |
|---|---|---:|---|---:|---:|
| NIFTY | ML model inputs | 0.930 | yes | 1.0% | 100% |
| NIFTY | DII futures | 0.990 | yes | 0.1% | 11% |
| NIFTY | FII futures flow | 0.982 | yes | 0.5% | 62% |
| BANKNIFTY | DII futures | 0.992 | yes | 0.4% | 50% |

## Noise floor

Answers shuffled in blocks of 20 days, 50 times; best line gain with no link at all.

| Index, question | Best seen | Null 95th | Shuffles at or above |
|---|---:|---:|---:|
| NIFTY open to close | 0.0007 | 0.0011 | 14% |
| NIFTY size | 0.0037 | 0.0037 | 6% |
| BANKNIFTY open to close | 0.0016 | 0.0013 | 4% |
| BANKNIFTY gap | 0.0046 | 0.0012 | 0% |

## Trade check, open to close (information only)

Buy when the chance of up is above the past share, else sell; 0.053% a round trip.

| | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day |
|---|---:|---:|---:|---:|---:|---:|---:|
| NIFTY, ML model | 1,646 | 50.4% | 1.03 | 0.14 | +13.5% | 34.0% | 1 |
| NIFTY, Client futures | 1,635 | 49.2% | 0.94 | -0.33 | -31.5% | 54.8% | 1 |
| NIFTY, always buy | 1,646 | 49.4% | 0.86 | -0.77 | -72.4% | 73.4% | 1 |
| BANKNIFTY, Client futures | 1,634 | 50.2% | 1.01 | 0.04 | +5.5% | 52.7% | 1 |
| BANKNIFTY, always buy | 1,634 | 48.2% | 0.90 | -0.58 | -76.3% | 85.2% | 1 |

## What this does and does not show

- Supported: positioning in these files does not call the next session's direction better than the base rate.
- Closest hints, unproven: Bank Nifty's gap from option positioning (raw 4.6%, beat every shuffle, but mostly in the
  second half), and next day size from DII futures and from the ML model's inputs (1% to 7% smaller error). Picked
  after looking, so any check of them on newer days is a new, exploratory test.
- A gap call cannot be traded on NSE before the open.
- 18 Nov 2024 to 9 Jul 2025 was not read.

## The three hints on newer days (exploratory, 26 December 2026)

The owner asked to check the three hints once. Rules committed before the run, run 51834361375. Fitted on every
earlier day, scored 7 Aug 2025 to 22 Dec 2026 (about 340 days; prices on these days were read before by other
studies, the participant files were not). Holm over these 3 tries. No pass.

| Hint | Result on newer days | Both halves | Chance (raw) | After correction | Verdict |
|---|---|---|---:|---:|---|
| Bank Nifty gap from option positioning | right 51.6%, usual side 51.3%, log loss gain +0.0002 | no | 49% | 98% | fail |
| Nifty size from DII futures | error 1.007 of plain (worse) | no | 82% | 98% | fail |
| Nifty size from the ML model's inputs | error 0.945 of plain | yes, barely in the second | 2.8% | 8.5% | fail |

The ML model's inputs cut next day size error by 7% on dev days and 5.5% on newer days. That is the only thing seen
twice, but it missed the bar, and most of those inputs are price, range and option wall figures, not participant
positions, so it is not evidence for the participant files.
