# Next-day model on NSE history: result

**Fail.** No model passed. Nothing is built on the site and nothing is traded from it.

The rules and code were committed before the run (`services/engine/engine/nse_ml_study.py`, rules page
https://claude.ai/artifact/X99x9CnP2Y5XHVhJvL4ixb). One run, GitHub Actions run 51696831618, 25 December 2026.

## Days

- 2,449 sessions read, 29 December 2014 to 13 November 2024. Nothing later was taken out of any file.
- 2,395 usable. 32 of 2,427 eligible sessions dropped (1.3%).
- 1,645 forecasts, 9 February 2018 to 12 November 2024. The future rose from open to close on 52.2% of them.

## Direction: buy or sell the near Nifty future at the next open, exit at that close

Cost 0.053% a round trip. No leverage. Return is the sum of each trade's percent of price.

| | Ridge line | Boosted trees | Always buy |
|---|---:|---:|---:|
| Trades | 1,645 | 1,645 | 1,645 |
| Win rate | 50.6% | 49.1% | 49.4% |
| Profit factor | 1.05 | 0.89 | 0.86 |
| Sharpe | 0.26 | -0.64 | -0.77 |
| Return | +24.5% | -60.7% | -73.2% |
| Max drawdown | 34.5% | 78.2% | 73.4% |
| Trades a session | 1 | 1 | 1 |
| Points after cost | +601 | -10,678 | -13,341 |
| Right direction | 53.3% | 52.4% | |
| Return, first half | +34.4% | -30.9% | |
| Return, second half | -9.8% | -29.7% | |
| Chance of luck, after 4 tries | 0.5% | 88% | |
| Passes | no (second half lost) | no | |

## Size: next session's high less low, over its open

| | Ridge line | Boosted trees |
|---|---:|---:|
| Error against the plain range model | 9% worse | 18% worse |
| Passes | no | no |

The luck figure for both size models was low (0.04% after 4 tries): their adjustments to the plain model are not
random in time, but they add more error than they remove, so they fail.

## What this does and does not show

- The ridge line's direction calls were better than shuffled calls over all 1,645 days, but it lost money in the
  later half. That is not something to trade.
- The 160 unseen sessions, 18 November 2024 to 9 July 2025, were not opened.
- Per the rules: not retuned on these days.

## Why the ridge line faded (looked at afterwards, not a test)

The owner asked to improve the simple model, so the same forecasts were taken apart
(`services/engine/engine/nse_ml_diagnose.py`, run 51703908780). These days are already used: what follows suggests
ideas and proves nothing.

Percent of price per trade. Cost is 0.053.

| Year | Trades | Right | Before cost | After cost |
|---|---:|---:|---:|---:|
| 2018 (from 9 Feb) | 218 | 53.7% | 0.076 | 0.023 |
| 2019 | 244 | 53.3% | 0.066 | 0.013 |
| 2020 | 252 | 54.8% | 0.186 | 0.133 |
| 2021 | 225 | 57.8% | 0.053 | 0.000 |
| 2022 | 248 | 53.2% | 0.068 | 0.015 |
| 2023 | 241 | 47.3% | -0.009 | -0.062 |
| 2024 (to 12 Nov) | 217 | 53.5% | 0.025 | -0.028 |

- **2020 made all the profit.** It earned 33.6%; the other years together lost 9.1% after cost.
- **Few days.** Before cost the run summed to 111.7%; the best 10 trades were 50.7 of it, the best 30 were 93.6.
- **Stronger calls were not better.** By forecast strength there is no order, and after July 2021 the strongest
  fifth did worst. Skipping weak calls has no support.
- **Neither side is the problem.** Long and short calls both weakened.
- **Inputs faded.** Correlation with the next open-to-close move, first half then second: call wall distance 0.14 to
  -0.02, FII futures change 0.11 to -0.02, Client futures change -0.09 to -0.01. Today's return (-0.05, -0.09) and
  FII put change (-0.04, -0.05) kept their sign. All are small.
- **Overnight gap.** The calls lost 0.035% a day in the gap in the first half and gained 0.030% in the second, so
  more of the move may now happen before the open. Weak evidence: it includes the market's usual overnight drift.

## Two changes to the ridge line: all fail

The owner approved them on a card after reading the diagnosis. Rules and code were committed before the run
(`services/engine/engine/nse_ml_retry.py`, run 51714000313). Same days, rows, cost and pass marks. Every column is
1,645 trades, one a session.

| | First model | Last 750 sessions only | Target: move over the day's range | Both |
|---|---:|---:|---:|---:|
| Return | +24.5% | +13.8% | -82.7% | -50.2% |
| Sharpe | 0.26 | 0.15 | -0.87 | -0.53 |
| Profit factor | 1.05 | 1.03 | 0.85 | 0.90 |
| Win rate | 50.6% | 49.4% | 46.6% | 48.8% |
| Max drawdown | 34.5% | 57.4% | 93.2% | 54.1% |
| Points after cost | +601 | -5,228 | -14,482 | -9,538 |
| Return, first half | +34.4% | +61.9% | -38.7% | -22.8% |
| Return, second half | -9.8% | -48.1% | -44.0% | -27.5% |
| Passes | no | no | no | no |

"The day's range" is the range of the day the call is made, which is known that evening. That makes 7 tries on these
days. The 160 unseen sessions are still unopened.
