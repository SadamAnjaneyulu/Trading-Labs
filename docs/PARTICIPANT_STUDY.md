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

## Four ML models on every participant field (26 December 2026)

The owner asked for 3 to 4 ML models side by side on all the participant fields. Rules and code:
`services/engine/engine/participant_ml.py`, committed before the run. Run 51956931916. **No model passed.**

- Inputs: 104, from every long and short pair (index and stock futures, index and stock calls and puts, totals) for
  FII, DII, Pro and Client: open interest net share and its change, volume net share and share of all trading.
- Models: logistic regression, random forest, gradient boosted trees, k nearest neighbours. Walk forward, no tuning.
- Targets: next session up or down, close to close and open to close, Nifty and Bank Nifty. 16 tries, plus 119
  earlier tries on these files in the correction. Dev days only, about 1,410 scored days each (2019 to Nov 2024).
- Z score: accuracy against always up, in standard errors. F1 is for calling up.

| Index, target | Model | Accuracy | Always up | Previous day | Precision | Recall | F1 | AUC | Z | Chance raw | After correction |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NIFTY close to close | Logistic | 53.9% | 54.4% | 55.2% | 0.56 | 0.70 | 0.62 | 0.539 | -0.4 | 1.1% | 100% |
| NIFTY close to close | Random forest | 54.7% | 54.4% | 55.2% | 0.56 | 0.79 | 0.66 | 0.548 | 0.2 | 0.4% | 59% |
| NIFTY close to close | Boosted trees | 54.9% | 54.4% | 55.2% | 0.57 | 0.73 | 0.64 | 0.546 | 0.4 | 0.2% | 27% |
| NIFTY close to close | Nearest neighbours | 51.9% | 54.4% | 55.2% | 0.55 | 0.68 | 0.61 | 0.509 | -1.9 | 32% | 100% |
| NIFTY open to close | Logistic | 53.0% | 52.3% | 49.5% | 0.55 | 0.56 | 0.55 | 0.540 | 0.6 | 0.3% | 46% |
| NIFTY open to close | Random forest | 54.3% | 52.3% | 49.5% | 0.55 | 0.67 | 0.61 | 0.541 | 1.5 | 0.2% | 27% |
| NIFTY open to close | Boosted trees | 53.7% | 52.3% | 49.5% | 0.55 | 0.60 | 0.57 | 0.542 | 1.1 | 0.2% | 27% |
| NIFTY open to close | Nearest neighbours | 51.7% | 52.3% | 49.5% | 0.53 | 0.60 | 0.56 | 0.517 | -0.4 | 9.3% | 100% |
| BANKNIFTY close to close | Logistic | 51.7% | 52.9% | 52.1% | 0.54 | 0.64 | 0.58 | 0.508 | -0.9 | 31% | 100% |
| BANKNIFTY close to close | Random forest | 52.6% | 52.9% | 52.1% | 0.54 | 0.77 | 0.63 | 0.520 | -0.2 | 10% | 100% |
| BANKNIFTY close to close | Boosted trees | 51.9% | 52.9% | 52.1% | 0.54 | 0.68 | 0.60 | 0.502 | -0.7 | 47% | 100% |
| BANKNIFTY close to close | Nearest neighbours | 51.5% | 52.9% | 52.1% | 0.54 | 0.59 | 0.56 | 0.505 | -1.1 | 41% | 100% |
| BANKNIFTY open to close | Logistic | 51.6% | 50.7% | 48.0% | 0.52 | 0.56 | 0.54 | 0.524 | 0.6 | 4.6% | 100% |
| BANKNIFTY open to close | Random forest | 53.3% | 50.7% | 48.0% | 0.53 | 0.62 | 0.57 | 0.527 | 1.9 | 2.3% | 100% |
| BANKNIFTY open to close | Boosted trees | 53.1% | 50.7% | 48.0% | 0.54 | 0.57 | 0.55 | 0.526 | 1.8 | 2.5% | 100% |
| BANKNIFTY open to close | Nearest neighbours | 51.4% | 50.7% | 48.0% | 0.52 | 0.51 | 0.51 | 0.515 | 0.5 | 14% | 100% |

Trade check, open to close (information only, 0.053% a round trip, one trade a day):

| | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day |
|---|---:|---:|---:|---:|---:|---:|---:|
| NIFTY, random forest | 1,410 | 51.3% | 1.05 | 0.25 | +21.1% | 30.2% | 1 |
| NIFTY, boosted trees | 1,410 | 51.3% | 1.02 | 0.09 | +7.6% | 35.3% | 1 |
| NIFTY, always buy | 1,410 | 49.4% | 0.87 | -0.72 | -61.6% | 63.6% | 1 |
| BANKNIFTY, boosted trees | 1,410 | 51.0% | 1.09 | 0.43 | +51.7% | 30.2% | 1 |
| BANKNIFTY, random forest | 1,410 | 51.0% | 1.05 | 0.23 | +27.7% | 45.8% | 1 |
| BANKNIFTY, always buy | 1,410 | 48.6% | 0.90 | -0.55 | -65.8% | 76.9% | 1 |

What it shows: the tree models rank Nifty's next day slightly better than chance (AUC about 0.54, both halves, raw
chance 0.2%), but 135 tries have now been run on these files, and after counting them nothing is beyond luck.
Accuracy is at most 2 points above always up, and close to close never beats "same as today". Not tradable as is.

## Participant, option, index and heavy stock data combined (26 December 2026)

The owner's reasons: institutions sell options and hedge, and an index can only move through its heavy stocks.
Rules and code: `services/engine/engine/participant_combo.py`, committed before the run. Run 51959305235.
**No try passed.** 240 tries (4 families alone and in all 15 combinations, 4 models, 2 targets, 2 indices), with 163
earlier tries counted.

- Families: P participants (104 inputs), O option writers (9), I index path (10), S heavy stocks (17 Nifty, 13 Bank
  Nifty). All from day t, used for day t+1. Today's index move is the weighted move of its stocks, so only day t's
  stocks against day t+1's index is a real question.
- Scored only about 300 days, 29 Jun 2022 to 13 Nov 2024. A try needed every input of all four families, and 4 in 10
  days from 2019 missed one (counted in run 51961255682, which scored nothing): the option "put call change" is
  missing on each weekly expiry switch, DII holds no index calls in 2023 and 2024 so its call share is undefined, and
  the stock inputs need 20 days of history after the equity file starts.
- Across all 240 tries the mean AUC was 0.496, and 44% were above 0.5: what chance alone gives.

Best model of the four for each family alone and for all four together (picked after the run, so it flatters):

| Index, target | Family | Accuracy | Always up | Previous day | F1 | AUC | Z | Chance raw |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| NIFTY open to close | P | 51.8% | 52.8% | 47.5% | 0.60 | 0.520 | -0.3 | 31% |
| NIFTY open to close | O | 50.8% | 52.8% | 47.5% | 0.67 | 0.544 | -0.7 | 15% |
| NIFTY open to close | I | 53.8% | 52.8% | 47.5% | 0.64 | 0.514 | 0.3 | 30% |
| NIFTY open to close | S | 52.5% | 52.8% | 47.5% | 0.60 | 0.526 | -0.1 | 19% |
| NIFTY open to close | all four | 53.2% | 52.8% | 47.5% | 0.62 | 0.529 | 0.1 | 14% |
| BANKNIFTY open to close | P | 57.2% | 53.9% | 46.1% | 0.63 | 0.579 | 1.2 | 0.8% |
| BANKNIFTY open to close | O | 52.2% | 53.9% | 46.1% | 0.61 | 0.502 | -0.6 | 46% |
| BANKNIFTY open to close | I | 55.2% | 53.9% | 46.1% | 0.61 | 0.539 | 0.5 | 12% |
| BANKNIFTY open to close | S | 55.9% | 53.9% | 46.1% | 0.63 | 0.555 | 0.7 | 4.6% |
| BANKNIFTY open to close | all four | 57.6% | 53.9% | 46.1% | 0.63 | 0.559 | 1.3 | 2.3% |
| NIFTY close to close | all four | 53.0% | 55.4% | 53.0% | 0.63 | 0.538 | -0.8 | 12% |
| BANKNIFTY close to close | all four | 50.0% | 55.1% | 50.0% | 0.55 | 0.487 | -1.8 | 66% |

What adds value: the mean AUC of the tries holding a family against those without it was 0.499 against 0.493 for
participants, 0.497 against 0.496 for options, 0.495 against 0.498 for the index path, and 0.499 against 0.494 for
heavy stocks. Combining families added nothing on these days. After correction every chance is 100%.

## The combined run, repaired (26 December 2026)

The owner said "Repair and rerun". Two fixes, committed before the run: the option chain change reads the same
expiry on the day before when the weekly expiry switches, and a participant holding nothing in a pair has a net share
of 0. Run 51961937097. Same 240 tries, counted again: 403 earlier tries in the correction. **No try passed.**

- Rows with every input: 1,208 (Nifty) and 1,186 (Bank Nifty), against about 800 before. Scored 705 days,
  7 Dec 2021 to 13 Nov 2024.
- Mean AUC over the 240 tries 0.510, 71% above 0.5. The tries share inputs and days, so they are not 240 separate
  checks. The best ones were stronger in the first half of the scored days and gone in the second.
- What adds value (mean AUC with the family against without): participants 0.513 against 0.506, index path 0.511
  against 0.508, options 0.510 against 0.510, heavy stocks 0.509 against 0.511.

Best model of the four for each family alone and for all four together (picked after the run, so it flatters):

| Index, target | Family | Accuracy | Always up | Previous day | F1 | AUC | Z | Chance raw |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| NIFTY open to close | P | 53.3% | 52.1% | 47.9% | 0.58 | 0.517 | 0.6 | 16% |
| NIFTY open to close | O | 52.0% | 52.1% | 47.9% | 0.66 | 0.523 | -0.1 | 15% |
| NIFTY open to close | I | 54.1% | 52.1% | 47.9% | 0.63 | 0.520 | 1.1 | 19% |
| NIFTY open to close | S | 52.5% | 52.1% | 47.9% | 0.59 | 0.529 | 0.2 | 4.1% |
| NIFTY open to close | all four | 52.5% | 52.1% | 47.9% | 0.57 | 0.536 | 0.2 | 5.0% |
| NIFTY close to close | P | 54.3% | 53.0% | 53.8% | 0.60 | 0.544 | 0.7 | 2.7% |
| NIFTY close to close | all four | 56.0% | 53.0% | 53.8% | 0.62 | 0.549 | 1.6 | 1.8% |
| BANKNIFTY open to close | P | 51.5% | 50.9% | 46.2% | 0.47 | 0.530 | 0.3 | 4.2% |
| BANKNIFTY open to close | all four | 52.9% | 50.9% | 46.2% | 0.50 | 0.541 | 1.1 | 1.5% |
| BANKNIFTY close to close | all four | 54.4% | 53.2% | 51.0% | 0.63 | 0.520 | 0.6 | 20% |

Best single try: Nifty close to close, participants plus index path, boosted trees: 56.2% right against 53.0% always
up, AUC 0.552 (0.590 first half, 0.497 second half), raw chance 1.3%, 100% after correction.
