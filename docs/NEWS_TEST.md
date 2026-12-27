# News release test: every result
Run on GitHub Actions on 27 December 2026. Rules: the first lines of `services/engine/engine/news_study.py`. Raw numbers: `docs/news/older.json`, `docs/news/newer.json`.
- Older days: 138 tries, 32 passed.
- Newer days (opened once, only those): 32 tries, 29 passed.

## Move size (60 tries)

"Release" and "ordinary" are the middle move on release days and on comparison days, each divided by the same window's usual size over the 20 days before. "Luck" is the chance of luck after correcting for every try (Holm).

| Release | Market | Window | Older: cases | release | ordinary | luck | Older | Newer: cases | release | ordinary | luck | Newer |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| US CPI | NQ | move size, 15 min | 34 | 5.63 | 0.91 | 0.0069 | passed | 16 | 4.03 | 0.96 | 0.0016 | passed |
| US CPI | NQ | move size, 60 min | 34 | 3.79 | 0.95 | 0.0069 | passed | 16 | 2.26 | 0.96 | 0.0016 | passed |
| US CPI | ES | move size, 15 min | 34 | 5.61 | 0.88 | 0.0069 | passed | 16 | 3.94 | 0.93 | 0.0016 | passed |
| US CPI | ES | move size, 60 min | 34 | 3.98 | 0.92 | 0.0069 | passed | 16 | 2.70 | 0.95 | 0.0016 | passed |
| US CPI | BTC | move size, 15 min | 58 | 3.25 | 1.08 | 0.0069 | passed | 16 | 3.64 | 1.04 | 0.0016 | passed |
| US CPI | BTC | move size, 60 min | 58 | 2.54 | 1.08 | 0.0069 | passed | 16 | 2.22 | 1.08 | 0.0016 | passed |
| US jobs | NQ | move size, 15 min | 34 | 3.92 | 0.92 | 0.0069 | passed | 15 | 2.64 | 1.06 | 0.0016 | passed |
| US jobs | NQ | move size, 60 min | 33 | 3.33 | 1.04 | 0.0069 | passed | 14 | 1.94 | 1.00 | 0.0016 | passed |
| US jobs | ES | move size, 15 min | 34 | 3.66 | 0.97 | 0.0069 | passed | 15 | 2.76 | 1.06 | 0.0016 | passed |
| US jobs | ES | move size, 60 min | 33 | 2.87 | 1.07 | 0.0069 | passed | 14 | 1.78 | 1.00 | 0.0018 | passed |
| US jobs | BTC | move size, 15 min | 58 | 2.75 | 1.03 | 0.0069 | passed | 16 | 3.16 | 1.04 | 0.0016 | passed |
| US jobs | BTC | move size, 60 min | 58 | 1.71 | 1.12 | 0.0069 | passed | 16 | 2.28 | 1.08 | 0.0016 | passed |
| US producer prices | NQ | move size, 15 min | 34 | 2.18 | 0.97 | 0.0069 | passed | 16 | 2.53 | 1.00 | 0.0016 | passed |
| US producer prices | NQ | move size, 60 min | 34 | 1.49 | 0.99 | 0.0112 | passed | 16 | 1.55 | 0.97 | 0.0018 | passed |
| US producer prices | ES | move size, 15 min | 34 | 2.42 | 0.97 | 0.0069 | passed | 16 | 2.54 | 0.96 | 0.0016 | passed |
| US producer prices | ES | move size, 60 min | 34 | 1.54 | 1.00 | 0.0069 | passed | 16 | 1.55 | 0.96 | 0.0042 | passed |
| US producer prices | BTC | move size, 15 min | 57 | 1.37 | 1.10 | 1.0000 | failed |  |  |  |  | not opened |
| US producer prices | BTC | move size, 60 min | 57 | 1.18 | 1.12 | 1.0000 | failed |  |  |  |  | not opened |
| US GDP | NQ | move size, 15 min | 34 | 1.78 | 1.18 | 0.0069 | passed | 16 | 1.88 | 1.03 | 0.0016 | passed |
| US GDP | NQ | move size, 60 min | 34 | 1.38 | 1.09 | 0.3360 | failed |  |  |  |  | not opened |
| US GDP | ES | move size, 15 min | 34 | 1.75 | 1.22 | 0.0218 | passed | 16 | 1.62 | 1.00 | 0.0047 | passed |
| US GDP | ES | move size, 60 min | 34 | 1.38 | 1.10 | 0.7089 | failed |  |  |  |  | not opened |
| US GDP | BTC | move size, 15 min | 58 | 1.49 | 1.22 | 1.0000 | failed |  |  |  |  | not opened |
| US GDP | BTC | move size, 60 min | 58 | 1.32 | 1.16 | 1.0000 | failed |  |  |  |  | not opened |
| Fed decision | NQ | move size, 15 min | 23 | 4.08 | 1.06 | 0.0069 | passed | 11 | 2.79 | 1.16 | 0.0016 | passed |
| Fed decision | NQ | move size, 60 min | 23 | 3.44 | 1.03 | 0.0069 | passed | 11 | 2.80 | 1.02 | 0.0016 | passed |
| Fed decision | ES | move size, 15 min | 23 | 3.80 | 1.05 | 0.0069 | passed | 11 | 3.49 | 1.11 | 0.0016 | passed |
| Fed decision | ES | move size, 60 min | 23 | 3.14 | 0.99 | 0.0069 | passed | 11 | 2.93 | 0.98 | 0.0016 | passed |
| Fed decision | BTC | move size, 15 min | 38 | 4.32 | 1.06 | 0.0069 | passed | 12 | 3.86 | 1.23 | 0.0016 | passed |
| Fed decision | BTC | move size, 60 min | 38 | 3.32 | 1.15 | 0.0069 | passed | 12 | 3.56 | 1.13 | 0.0016 | passed |
| US oil stocks | NQ | move size, 15 min | 122 | 0.94 | 1.00 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | NQ | move size, 60 min | 122 | 0.92 | 0.99 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | ES | move size, 15 min | 122 | 0.95 | 0.97 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | ES | move size, 60 min | 122 | 0.92 | 0.99 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | BTC | move size, 15 min | 214 | 1.09 | 1.17 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | BTC | move size, 60 min | 214 | 1.14 | 1.16 | 1.0000 | failed |  |  |  |  | not opened |
| US CPI | Nifty | size of next opening gap | 58 | 1.27 | 0.90 | 1.0000 | failed |  |  |  |  | not opened |
| US CPI | Bank Nifty | size of next opening gap | 58 | 1.14 | 0.95 | 1.0000 | failed |  |  |  |  | not opened |
| US CPI | Sensex | size of next opening gap | 21 | 1.89 | 1.00 | 0.2915 | failed |  |  |  |  | not opened |
| US jobs | Nifty | size of next opening gap | 58 | 1.10 | 1.04 | 1.0000 | failed |  |  |  |  | not opened |
| US jobs | Bank Nifty | size of next opening gap | 58 | 0.88 | 1.09 | 1.0000 | failed |  |  |  |  | not opened |
| US jobs | Sensex | size of next opening gap | 22 | 1.04 | 0.77 | 1.0000 | failed |  |  |  |  | not opened |
| US producer prices | Nifty | size of next opening gap | 57 | 0.93 | 0.92 | 1.0000 | failed |  |  |  |  | not opened |
| US producer prices | Bank Nifty | size of next opening gap | 57 | 0.91 | 0.97 | 1.0000 | failed |  |  |  |  | not opened |
| US producer prices | Sensex | size of next opening gap | 20 | 1.04 | 0.98 | 1.0000 | failed |  |  |  |  | not opened |
| US GDP | Nifty | size of next opening gap | 58 | 1.07 | 0.93 | 1.0000 | failed |  |  |  |  | not opened |
| US GDP | Bank Nifty | size of next opening gap | 58 | 1.20 | 0.93 | 1.0000 | failed |  |  |  |  | not opened |
| US GDP | Sensex | size of next opening gap | 20 | 0.73 | 1.16 | 1.0000 | failed |  |  |  |  | not opened |
| Fed decision | Nifty | size of next opening gap | 38 | 1.69 | 0.93 | 0.0218 | passed | 11 | 0.48 | 0.93 | 1.0000 | failed |
| Fed decision | Bank Nifty | size of next opening gap | 38 | 1.77 | 0.98 | 0.0218 | passed | 11 | 1.25 | 0.88 | 0.5377 | failed |
| Fed decision | Sensex | size of next opening gap | 14 | 1.47 | 0.95 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | Nifty | size of next opening gap | 213 | 0.98 | 0.92 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | Bank Nifty | size of next opening gap | 213 | 0.94 | 0.98 | 1.0000 | failed |  |  |  |  | not opened |
| US oil stocks | Sensex | size of next opening gap | 75 | 0.96 | 0.92 | 1.0000 | failed |  |  |  |  | not opened |
| RBI policy | Nifty | move size, 15 min | 29 | 1.77 | 0.98 | 0.0069 | passed | 8 | 1.93 | 1.07 | 0.0018 | passed |
| RBI policy | Nifty | move size, 60 min | 29 | 1.67 | 1.01 | 0.0069 | passed | 8 | 1.87 | 1.02 | 0.0016 | passed |
| RBI policy | Bank Nifty | move size, 15 min | 29 | 2.22 | 0.98 | 0.0069 | passed | 8 | 2.13 | 1.03 | 0.0016 | passed |
| RBI policy | Bank Nifty | move size, 60 min | 29 | 1.92 | 1.02 | 0.0069 | passed | 8 | 1.89 | 1.03 | 0.0016 | passed |
| RBI policy | Sensex | move size, 15 min | 11 | 1.74 | 1.02 | 0.3432 | failed |  |  |  |  | not opened |
| RBI policy | Sensex | move size, 60 min | 11 | 1.64 | 1.00 | 0.4326 | failed |  |  |  |  | not opened |

## Direction, older days (78 tries)

After costs, one unit a trade, not compounded.

| Release | Market | Rule | Cases | Carry on or fade | Luck | Total trades | Win rate % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day | Result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| US CPI | NQ | direction of first 5 min, exit minute 60 | 35 | carry on | 1.0000 | 35 | 51.4 | 1.4 | 0.42 | 2.11 | 3.03 | 0.048 | failed |
| US CPI | NQ | direction of first 5 min, exit 16:00 New York | 35 | fade | 1.0000 | 35 | 48.6 | 1.16 | 0.18 | 3.06 | 6.86 | 0.048 | failed |
| US CPI | ES | direction of first 5 min, exit minute 60 | 35 | carry on | 1.0000 | 35 | 57.1 | 1.39 | 0.42 | 1.61 | 2.01 | 0.048 | failed |
| US CPI | ES | direction of first 5 min, exit 16:00 New York | 35 | carry on | 1.0000 | 35 | 57.1 | 1.03 | 0.03 | 0.38 | 5.76 | 0.048 | failed |
| US CPI | BTC | direction of first 5 min, exit minute 60 | 59 | carry on | 1.0000 | 59 | 50.8 | 1.72 | 0.65 | 11.39 | 4.94 | 0.033 | failed |
| US CPI | BTC | direction of first 5 min, exit 4 hours | 59 | carry on | 1.0000 | 59 | 45.8 | 0.94 | -0.08 | -2.61 | 11.29 | 0.033 | failed |
| US jobs | NQ | direction of first 5 min, exit minute 60 | 34 | fade | 1.0000 | 34 | 61.8 | 2.05 | 0.89 | 4.37 | 1.7 | 0.047 | failed |
| US jobs | NQ | direction of first 5 min, exit 16:00 New York | 34 | fade | 1.0000 | 34 | 64.7 | 2.47 | 1.2 | 16.13 | 2.85 | 0.047 | failed |
| US jobs | ES | direction of first 5 min, exit minute 60 | 34 | fade | 1.0000 | 34 | 52.9 | 1.93 | 0.83 | 3.26 | 1.36 | 0.047 | failed |
| US jobs | ES | direction of first 5 min, exit 16:00 New York | 34 | fade | 1.0000 | 34 | 64.7 | 2.37 | 1.12 | 11.15 | 2.3 | 0.047 | failed |
| US jobs | BTC | direction of first 5 min, exit minute 60 | 59 | carry on | 1.0000 | 59 | 47.5 | 0.82 | -0.25 | -3.15 | 5.78 | 0.033 | failed |
| US jobs | BTC | direction of first 5 min, exit 4 hours | 59 | fade | 1.0000 | 59 | 50.8 | 1.34 | 0.34 | 10.72 | 7.77 | 0.033 | failed |
| US producer prices | NQ | direction of first 5 min, exit minute 60 | 35 | fade | 1.0000 | 35 | 48.6 | 1.0 | -0.0 | -0.01 | 1.92 | 0.048 | failed |
| US producer prices | NQ | direction of first 5 min, exit 16:00 New York | 35 | carry on | 1.0000 | 35 | 57.1 | 1.24 | 0.31 | 3.58 | 5.36 | 0.048 | failed |
| US producer prices | ES | direction of first 5 min, exit minute 60 | 34 | carry on | 1.0000 | 34 | 52.9 | 0.69 | -0.48 | -0.91 | 1.59 | 0.047 | failed |
| US producer prices | ES | direction of first 5 min, exit 16:00 New York | 34 | carry on | 1.0000 | 34 | 58.8 | 1.56 | 0.64 | 5.08 | 1.91 | 0.047 | failed |
| US producer prices | BTC | direction of first 5 min, exit minute 60 | 58 | carry on | 1.0000 | 58 | 36.2 | 0.6 | -0.63 | -7.01 | 7.1 | 0.033 | failed |
| US producer prices | BTC | direction of first 5 min, exit 4 hours | 58 | carry on | 1.0000 | 58 | 50.0 | 1.11 | 0.13 | 3.9 | 10.4 | 0.033 | failed |
| US GDP | NQ | direction of first 5 min, exit minute 60 | 34 | fade | 1.0000 | 34 | 41.2 | 0.9 | -0.14 | -0.37 | 1.34 | 0.047 | failed |
| US GDP | NQ | direction of first 5 min, exit 16:00 New York | 34 | fade | 1.0000 | 34 | 58.8 | 1.34 | 0.33 | 5.79 | 8.63 | 0.047 | failed |
| US GDP | ES | direction of first 5 min, exit minute 60 | 34 | fade | 1.0000 | 34 | 47.1 | 1.1 | 0.12 | 0.26 | 1.01 | 0.047 | failed |
| US GDP | ES | direction of first 5 min, exit 16:00 New York | 34 | carry on | 1.0000 | 34 | 47.1 | 0.73 | -0.35 | -3.91 | 9.69 | 0.047 | failed |
| US GDP | BTC | direction of first 5 min, exit minute 60 | 58 | carry on | 1.0000 | 58 | 34.5 | 0.68 | -0.47 | -6.43 | 9.66 | 0.033 | failed |
| US GDP | BTC | direction of first 5 min, exit 4 hours | 58 | carry on | 1.0000 | 58 | 37.9 | 0.77 | -0.33 | -8.1 | 18.03 | 0.033 | failed |
| Fed decision | NQ | direction of first 5 min, exit minute 60 | 23 | fade | 0.0112 | 23 | 60.9 | 2.32 | 0.87 | 7.54 | 2.18 | 0.032 | passed |
| Fed decision | NQ | direction of first 5 min, exit 16:00 New York | 23 | fade | 0.0112 | 23 | 60.9 | 2.45 | 0.92 | 12.05 | 3.35 | 0.032 | passed |
| Fed decision | ES | direction of first 5 min, exit minute 60 | 23 | fade | 1.0000 | 23 | 52.2 | 1.39 | 0.35 | 2.27 | 3.21 | 0.032 | failed |
| Fed decision | ES | direction of first 5 min, exit 16:00 New York | 23 | fade | 1.0000 | 23 | 43.5 | 1.31 | 0.3 | 3.06 | 4.49 | 0.032 | failed |
| Fed decision | BTC | direction of first 5 min, exit minute 60 | 38 | fade | 1.0000 | 38 | 42.1 | 1.03 | 0.03 | 0.66 | 6.94 | 0.021 | failed |
| Fed decision | BTC | direction of first 5 min, exit 4 hours | 38 | fade | 1.0000 | 38 | 47.4 | 1.05 | 0.05 | 1.94 | 15.32 | 0.021 | failed |
| US oil stocks | NQ | direction of first 5 min, exit minute 60 | 125 | carry on | 1.0000 | 125 | 57.6 | 1.53 | 1.06 | 6.96 | 1.66 | 0.173 | failed |
| US oil stocks | NQ | direction of first 5 min, exit 16:00 New York | 124 | carry on | 1.0000 | 124 | 52.4 | 0.9 | -0.25 | -5.59 | 11.34 | 0.172 | failed |
| US oil stocks | ES | direction of first 5 min, exit minute 60 | 123 | carry on | 1.0000 | 123 | 48.0 | 1.01 | 0.03 | 0.16 | 2.3 | 0.17 | failed |
| US oil stocks | ES | direction of first 5 min, exit 16:00 New York | 122 | carry on | 1.0000 | 122 | 55.7 | 0.99 | -0.02 | -0.29 | 7.27 | 0.169 | failed |
| US oil stocks | BTC | direction of first 5 min, exit minute 60 | 216 | fade | 1.0000 | 216 | 41.2 | 0.71 | -0.76 | -19.97 | 22.12 | 0.121 | failed |
| US oil stocks | BTC | direction of first 5 min, exit 4 hours | 216 | fade | 1.0000 | 216 | 49.1 | 0.94 | -0.14 | -6.85 | 22.77 | 0.121 | failed |
| US CPI | Nifty | direction of gap, exit 10:15 | 59 | carry on | 1.0000 | 59 | 30.5 | 0.54 | -0.83 | -5.09 | 6.47 | 0.049 | failed |
| US CPI | Nifty | direction of gap, exit 15:30 | 59 | fade | 1.0000 | 59 | 54.2 | 1.02 | 0.03 | 0.42 | 4.34 | 0.049 | failed |
| US CPI | Bank Nifty | direction of gap, exit 10:15 | 59 | fade | 1.0000 | 59 | 50.8 | 0.95 | -0.06 | -0.54 | 2.88 | 0.049 | failed |
| US CPI | Bank Nifty | direction of gap, exit 15:30 | 59 | fade | 1.0000 | 59 | 49.2 | 1.35 | 0.39 | 7.58 | 4.33 | 0.049 | failed |
| US CPI | Sensex | direction of gap, exit 10:15 | 22 | fade | 1.0000 | 22 | 72.7 | 1.09 | 0.13 | 0.17 | 1.34 | 0.049 | failed |
| US CPI | Sensex | direction of gap, exit 15:30 | 22 | carry on | 1.0000 | 22 | 50.0 | 0.84 | -0.23 | -1.04 | 4.76 | 0.049 | failed |
| US jobs | Nifty | direction of gap, exit 10:15 | 58 | carry on | 1.0000 | 58 | 53.4 | 0.82 | -0.24 | -1.57 | 3.24 | 0.048 | failed |
| US jobs | Nifty | direction of gap, exit 15:30 | 58 | fade | 1.0000 | 58 | 46.6 | 0.7 | -0.41 | -5.98 | 9.47 | 0.048 | failed |
| US jobs | Bank Nifty | direction of gap, exit 10:15 | 58 | fade | 1.0000 | 58 | 46.6 | 0.68 | -0.48 | -5.06 | 8.62 | 0.048 | failed |
| US jobs | Bank Nifty | direction of gap, exit 15:30 | 58 | fade | 1.0000 | 58 | 55.2 | 1.01 | 0.02 | 0.34 | 6.84 | 0.048 | failed |
| US jobs | Sensex | direction of gap, exit 10:15 | 23 | fade | 1.0000 | 23 | 47.8 | 0.8 | -0.3 | -0.61 | 1.87 | 0.051 | failed |
| US jobs | Sensex | direction of gap, exit 15:30 | 23 | fade | 1.0000 | 23 | 52.2 | 0.92 | -0.12 | -0.5 | 4.45 | 0.051 | failed |
| US producer prices | Nifty | direction of gap, exit 10:15 | 57 | carry on | 1.0000 | 57 | 28.1 | 0.45 | -0.98 | -5.84 | 6.85 | 0.047 | failed |
| US producer prices | Nifty | direction of gap, exit 15:30 | 57 | fade | 1.0000 | 57 | 40.4 | 1.22 | 0.23 | 2.75 | 4.2 | 0.047 | failed |
| US producer prices | Bank Nifty | direction of gap, exit 10:15 | 57 | fade | 1.0000 | 57 | 52.6 | 0.92 | -0.1 | -0.79 | 2.75 | 0.047 | failed |
| US producer prices | Bank Nifty | direction of gap, exit 15:30 | 57 | fade | 1.0000 | 57 | 49.1 | 1.61 | 0.53 | 9.02 | 3.85 | 0.047 | failed |
| US producer prices | Sensex | direction of gap, exit 10:15 | 21 | carry on | 1.0000 | 21 | 28.6 | 0.38 | -1.3 | -1.8 | 2.13 | 0.046 | failed |
| US producer prices | Sensex | direction of gap, exit 15:30 | 21 | carry on | 1.0000 | 21 | 52.4 | 1.11 | 0.15 | 0.34 | 2.26 | 0.046 | failed |
| US GDP | Nifty | direction of gap, exit 10:15 | 58 | carry on | 1.0000 | 58 | 41.4 | 0.59 | -0.63 | -4.51 | 4.9 | 0.048 | failed |
| US GDP | Nifty | direction of gap, exit 15:30 | 58 | carry on | 1.0000 | 58 | 51.7 | 1.0 | 0.01 | 0.09 | 5.2 | 0.048 | failed |
| US GDP | Bank Nifty | direction of gap, exit 10:15 | 58 | fade | 1.0000 | 58 | 51.7 | 1.08 | 0.1 | 0.91 | 2.9 | 0.048 | failed |
| US GDP | Bank Nifty | direction of gap, exit 15:30 | 58 | fade | 1.0000 | 58 | 53.4 | 1.25 | 0.27 | 5.68 | 7.26 | 0.048 | failed |
| US GDP | Sensex | direction of gap, exit 10:15 | 21 | carry on | 1.0000 | 21 | 47.6 | 0.72 | -0.43 | -0.77 | 1.55 | 0.046 | failed |
| US GDP | Sensex | direction of gap, exit 15:30 | 21 | carry on | 1.0000 | 21 | 47.6 | 1.07 | 0.09 | 0.34 | 3.86 | 0.046 | failed |
| Fed decision | Nifty | direction of gap, exit 10:15 | 38 | carry on | 1.0000 | 38 | 42.1 | 0.68 | -0.46 | -2.27 | 3.71 | 0.032 | failed |
| Fed decision | Nifty | direction of gap, exit 15:30 | 38 | fade | 1.0000 | 38 | 44.7 | 0.92 | -0.09 | -1.05 | 3.74 | 0.032 | failed |
| Fed decision | Bank Nifty | direction of gap, exit 10:15 | 38 | fade | 1.0000 | 38 | 50.0 | 1.24 | 0.23 | 1.62 | 1.76 | 0.032 | failed |
| Fed decision | Bank Nifty | direction of gap, exit 15:30 | 38 | fade | 1.0000 | 38 | 50.0 | 1.71 | 0.57 | 9.44 | 2.52 | 0.032 | failed |
| Fed decision | Sensex | direction of gap, exit 10:15 | 14 | carry on | 1.0000 | 14 | 50.0 | 1.15 | 0.16 | 0.21 | 0.59 | 0.031 | failed |
| Fed decision | Sensex | direction of gap, exit 15:30 | 14 | fade | 1.0000 | 14 | 50.0 | 0.98 | -0.03 | -0.06 | 1.22 | 0.031 | failed |
| US oil stocks | Nifty | direction of gap, exit 10:15 | 215 | carry on | 1.0000 | 215 | 36.3 | 0.53 | -1.44 | -20.36 | 24.16 | 0.179 | failed |
| US oil stocks | Nifty | direction of gap, exit 15:30 | 215 | carry on | 1.0000 | 215 | 43.7 | 0.73 | -0.77 | -21.4 | 26.63 | 0.179 | failed |
| US oil stocks | Bank Nifty | direction of gap, exit 10:15 | 215 | carry on | 1.0000 | 215 | 40.0 | 0.68 | -0.77 | -16.42 | 25.35 | 0.179 | failed |
| US oil stocks | Bank Nifty | direction of gap, exit 15:30 | 215 | fade | 1.0000 | 215 | 47.4 | 1.0 | 0.0 | 0.01 | 11.71 | 0.179 | failed |
| US oil stocks | Sensex | direction of gap, exit 10:15 | 77 | carry on | 1.0000 | 77 | 36.4 | 0.53 | -1.65 | -6.36 | 6.87 | 0.17 | failed |
| US oil stocks | Sensex | direction of gap, exit 15:30 | 77 | carry on | 1.0000 | 77 | 41.6 | 0.77 | -0.71 | -5.16 | 7.91 | 0.17 | failed |
| RBI policy | Nifty | direction of first 5 min, exit minute 60 | 29 | fade | 1.0000 | 29 | 62.1 | 0.86 | -0.11 | -1.07 | 3.43 | 0.024 | failed |
| RBI policy | Nifty | direction of first 5 min, exit 15:30 | 29 | fade | 1.0000 | 29 | 58.6 | 1.01 | 0.01 | 0.07 | 3.13 | 0.024 | failed |
| RBI policy | Bank Nifty | direction of first 5 min, exit minute 60 | 29 | fade | 1.0000 | 29 | 48.3 | 1.14 | 0.1 | 1.65 | 5.31 | 0.024 | failed |
| RBI policy | Bank Nifty | direction of first 5 min, exit 15:30 | 29 | fade | 1.0000 | 29 | 51.7 | 1.13 | 0.11 | 1.95 | 6.35 | 0.024 | failed |
| RBI policy | Sensex | direction of first 5 min, exit minute 60 | 11 | fade | 1.0000 | 11 | 54.5 | 1.92 | 0.66 | 1.0 | 0.85 | 0.024 | failed |
| RBI policy | Sensex | direction of first 5 min, exit 15:30 | 11 | fade | 1.0000 | 11 | 54.5 | 3.5 | 1.02 | 2.57 | 0.39 | 0.024 | failed |

## Direction, newer days

| Release | Market | Rule | Cases | Carry on or fade | Luck | Total trades | Win rate % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day | Result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Fed decision | NQ | direction of first 5 min, exit minute 60 | 12 | fade | 1.0000 | 12 | 66.7 | 1.29 | 0.3 | 0.67 | 0.92 | 0.033 | failed |
| Fed decision | NQ | direction of first 5 min, exit 16:00 New York | 12 | fade | 0.0136 | 12 | 66.7 | 3.91 | 1.36 | 4.06 | 0.6 | 0.033 | passed |
