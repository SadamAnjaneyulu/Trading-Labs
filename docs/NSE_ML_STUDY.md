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
- Which inputs carried the first half was not examined. Looking now would be a new search on days already used.
- The 160 unseen sessions, 18 November 2024 to 9 July 2025, were not opened.
- Per the rules: not retuned on these days.
