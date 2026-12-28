# What Nifty does after the US moves

Rules approved on 27 December 2026 and committed before the run (engine/link_study.py). Days: 28 December 2021 to 14 November 2024. The newer days (10 July 2025 on) were not opened, because nothing passed.

## Result: 0 of 16 passed

No way of following or fading the US after 09:16 beat random same-weekday days once all 16 tries are allowed for. The US move shows in the opening gap, which cannot be traded from the previous close.

## The opening gap (a description, not a test)

| US move | Market | Days | Gap went the same way as US | Median gap |
|---|---|---|---|---|
| fell | NIFTY | 336 | 52.4% | -0.03% |
| fell 1% | NIFTY | 104 | 79.8% | -0.3% |
| rose | NIFTY | 369 | 87.5% | 0.31% |
| rose 1% | NIFTY | 117 | 94.0% | 0.5% |
| fell | BANKNIFTY | 336 | 60.4% | -0.08% |
| fell 1% | BANKNIFTY | 104 | 82.7% | -0.33% |
| rose | BANKNIFTY | 369 | 83.5% | 0.31% |
| rose 1% | BANKNIFTY | 117 | 91.5% | 0.52% |

## Every try (after costs, one unit a trade, returns summed)

| US move | Market | Out at | Side | Total Trades | Win Rate % | Profit Factor | Sharpe Ratio | Return % | Max Drawdown % | Trades per Day | Luck after 16 tries | Passed |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| fell | NIFTY | 10:15 | fade | 336 | 42.9 | 0.57 | -2.36 | -23.43 | 24.33 | 0.474 | 1.00 | no |
| fell | NIFTY | 15:30 | fade | 336 | 49.7 | 0.97 | -0.14 | -3.0 | 13.86 | 0.474 | 0.91 | no |
| fell | BANKNIFTY | 10:15 | fade | 336 | 46.4 | 0.87 | -0.58 | -8.38 | 15.23 | 0.474 | 1.00 | no |
| fell | BANKNIFTY | 15:30 | fade | 336 | 54.5 | 1.19 | 0.71 | 20.29 | 12.36 | 0.474 | 0.43 | no |
| fell 1% | NIFTY | 10:15 | carry on | 104 | 42.3 | 0.74 | -0.75 | -4.37 | 5.8 | 0.147 | 1.00 | no |
| fell 1% | NIFTY | 15:30 | carry on | 104 | 45.2 | 0.91 | -0.23 | -3.08 | 12.26 | 0.147 | 1.00 | no |
| fell 1% | BANKNIFTY | 10:15 | carry on | 104 | 51.0 | 0.83 | -0.45 | -3.66 | 6.03 | 0.147 | 1.00 | no |
| fell 1% | BANKNIFTY | 15:30 | fade | 104 | 47.1 | 0.98 | -0.05 | -0.87 | 9.26 | 0.147 | 1.00 | no |
| rose | NIFTY | 10:15 | fade | 371 | 43.7 | 0.67 | -1.78 | -18.34 | 20.84 | 0.523 | 1.00 | no |
| rose | NIFTY | 15:30 | fade | 371 | 46.6 | 0.99 | -0.04 | -0.82 | 11.45 | 0.523 | 1.00 | no |
| rose | BANKNIFTY | 10:15 | fade | 371 | 44.2 | 0.69 | -1.58 | -23.03 | 25.35 | 0.523 | 1.00 | no |
| rose | BANKNIFTY | 15:30 | fade | 371 | 49.6 | 1.04 | 0.17 | 5.09 | 10.69 | 0.523 | 0.75 | no |
| rose 1% | NIFTY | 10:15 | carry on | 117 | 43.6 | 0.56 | -1.46 | -9.35 | 9.89 | 0.165 | 1.00 | no |
| rose 1% | NIFTY | 15:30 | fade | 117 | 45.3 | 1.04 | 0.11 | 1.36 | 5.3 | 0.165 | 1.00 | no |
| rose 1% | BANKNIFTY | 10:15 | fade | 117 | 42.7 | 0.69 | -0.88 | -7.34 | 9.3 | 0.165 | 1.00 | no |
| rose 1% | BANKNIFTY | 15:30 | fade | 117 | 51.3 | 1.42 | 0.81 | 12.4 | 5.69 | 0.165 | 0.36 | no |
