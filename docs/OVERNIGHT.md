# Buying Nifty overnight: options against futures

`services/engine/engine/overnight_study.py`, run with the "Overnight study" workflow.

The idea is A. Yadav, "Overnight Returns" (SSRN 7808202). The paper measures close to open on the index, which cannot
be bought. This trades 15:20 to the next morning on things that can.

## Rules, fixed before any result (30 December 2026)

| | |
| --- | --- |
| Nights | Every trading day and the one after it, 1 January 2020 to 24 December 2026 |
| Buy | 15:20 |
| Sell | Next trading day at 09:20. 09:16 and 09:30 are reported beside it |
| Options | Buy the call and sell the put at the strike nearest Nifty at 15:20, nearest expiry after the exit day |
| Futures | Near month |
| Fills | Open of that minute, up to 2 minutes late, else the night is skipped and listed |
| Size | 65 units on Rs 2,00,000, no compounding. Return and drawdown are against that money |
| Costs | Zerodha's charges as read on 30 December 2026, Rs 20 an order, used for every year |
| Slippage | 0.5 point an option order and 1 point a futures order, then each doubled |

Every day in this range had already been seen by earlier studies, so no result here is out of sample evidence. Days
after 24 December 2026 are not read.

## Result

Run once on 30 December 2026 on the stored data (GitHub Actions run 52793097882). **It does not work with either
instrument, at any of the three exits.**

| 09:20 exit, 2020 to 2026 | Trades | Win % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Options, 0.5 point an order | 1,714 | 53.73 | 0.95 | -0.25 | -108.20 | 113.18 | 0.94 |
| Options, 1 point | 1,714 | 52.86 | 0.90 | -0.51 | -219.52 | 188.93 | 0.94 |
| Futures, 1 point | 1,652 | 49.27 | 0.74 | -1.50 | -612.87 | 609.82 | 0.90 |
| Futures, 2 points | 1,652 | 47.88 | 0.70 | -1.76 | -720.22 | 716.94 | 0.90 |

A loss above 100% means the Rs 2,00,000 would have been lost and more had to be added (65 units is about 8 times that
money at today's level).

Points a night at 09:20: the index rose 11.61, the options pair 2.16 (t 0.76) and the future 2.21 (t 0.78). So the
premium over the index shrank by about 9.4 points a night. Costs are 4.10 points for options and 13.62 for futures.

- Before costs the gain on either instrument cannot be told apart from zero.
- Options and futures agree night by night (correlation 0.999, median gap 3 points), so the two data sets check out.
- Options skipped 15 nights, several of them large falls, so the options numbers are if anything flattered.
- Futures skipped 77 nights, 70 because the near month is not stored (parts of February and March 2023, March and April
  2025, and August to November 2026). This is a hole in the stored Nifty futures.

### Every year, exit and slippage

```
Stored: 1729 index sessions, 82 futures contracts, 383 option expiries
Days read: 2020-01-01 to 2026-12-24, 1730 sessions, 1729 nights
Skipped, options 09:20: 15
  no index price at the entry: 7
  no option price at the entry: 5, index moved -49.7 points on average, largest -513
  no option price at the exit: 3, index moved -454.4 points on average, largest -454
Skipped, options 09:16: 16
  no index price at the entry: 7
  no option price at the entry: 5, index moved -46.3 points on average, largest -519
  no option price at the exit: 4, index moved -608.0 points on average, largest -717
Skipped, options 09:30: 15
  no index price at the entry: 7
  no option price at the entry: 5, index moved -14.2 points on average, largest -524
  no option price at the exit: 3
Skipped, futures 09:20: 77
  near month not stored: 70, index moved +19.6 points on average, largest -1013
  no futures price at the entry: 6
  no futures price at the exit: 1
Skipped, futures 09:16: 77
  near month not stored: 70, index moved +16.1 points on average, largest -875
  no futures price at the entry: 6
  no futures price at the exit: 1
Skipped, futures 09:30: 78
  near month not stored: 70, index moved +17.0 points on average, largest -860
  no futures price at the entry: 6
  no futures price at the exit: 2

== options, exit 09:20, slippage 0.5 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1714     53.73      0.95     -0.25   -108.20    113.18      0.94
2020           246     59.35      1.05      0.22     14.51     96.94      0.94
2021           246     60.57      1.26      1.34     61.15     22.67      0.94
2022           247     52.63      0.90     -0.62    -41.47     80.72      0.95
2023           245     54.29      1.03      0.16      5.51     33.94      0.94
2024           246     55.69      1.01      0.05      2.44     26.54      0.94
2025           245     47.35      0.85     -0.76    -46.09     71.56      0.94
2026           239     46.03      0.80     -1.21   -104.25    117.14      0.93
Extra, points a night: index 11.61, before costs 2.16, t 0.76, slippage 2.00, charges 2.10, net -1.94

== options, exit 09:20, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1714     52.86      0.90     -0.51   -219.52    188.93      0.94
2020           246     59.35      1.00     -0.02     -1.47    100.47      0.94
2021           246     58.94      1.18      0.99     45.17     25.20      0.94
2022           247     52.23      0.86     -0.87    -57.51     87.45      0.95
2023           245     52.65      0.95     -0.30    -10.40     40.86      0.94
2024           246     55.28      0.95     -0.25    -13.53     31.93      0.94
2025           245     46.12      0.81     -1.02    -62.00     75.64      0.94
2026           239     45.19      0.77     -1.39   -119.78    128.81      0.93
Extra, points a night: index 11.61, before costs 2.16, t 0.76, slippage 4.00, charges 2.10, net -3.94

== options, exit 09:16, slippage 0.5 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1713     52.71      0.93     -0.37   -146.24    137.75      0.94
2020           245     55.51      1.01      0.07      3.96     72.36      0.93
2021           246     59.35      1.16      0.89     37.16     23.51      0.94
2022           247     55.87      0.94     -0.34    -21.18     68.32      0.95
2023           245     52.65      0.96     -0.26     -8.46     38.50      0.94
2024           246     55.28      1.03      0.14      7.25     23.35      0.94
2025           245     46.12      0.93     -0.40    -21.69     59.06      0.94
2026           239     43.93      0.73     -1.72   -143.27    148.32      0.93
Extra, points a night: index 11.22, before costs 1.47, t 0.55, slippage 2.00, charges 2.10, net -2.63

== options, exit 09:16, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1713     52.01      0.88     -0.65   -257.50    237.91      0.94
2020           245     55.51      0.96     -0.20    -11.96     75.69      0.93
2021           246     58.94      1.09      0.51     21.18     26.25      0.94
2022           247     55.06      0.90     -0.60    -37.22     73.91      0.95
2023           245     51.02      0.88     -0.75    -24.37     46.35      0.94
2024           246     54.88      0.97     -0.17     -8.73     27.91      0.94
2025           245     44.49      0.87     -0.69    -37.60     63.11      0.94
2026           239     43.93      0.71     -1.91   -158.80    161.23      0.93
Extra, points a night: index 11.22, before costs 1.47, t 0.55, slippage 4.00, charges 2.10, net -4.63

== options, exit 09:30, slippage 0.5 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1714     52.39      0.95     -0.27   -120.87    120.87      0.94
2020           246     59.35      1.05      0.22     13.70     87.87      0.94
2021           246     56.50      1.25      1.32     63.84     19.31      0.94
2022           247     53.44      0.89     -0.71    -49.23     90.97      0.95
2023           245     54.69      1.03      0.20      7.69     38.69      0.94
2024           246     52.44      0.98     -0.10     -5.99     32.49      0.94
2025           245     47.76      0.89     -0.58    -35.04     72.74      0.94
2026           239     42.26      0.79     -1.29   -115.83    130.54      0.93
Extra, points a night: index 11.06, before costs 1.93, t 0.65, slippage 2.00, charges 2.10, net -2.17

== options, exit 09:30, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1714     51.40      0.91     -0.52   -232.19    194.01      0.94
2020           246     59.35      0.99     -0.04     -2.28     91.10      0.94
2021           246     56.10      1.19      0.99     47.86     20.94      0.94
2022           247     51.42      0.85     -0.94    -65.27     98.15      0.95
2023           245     51.84      0.96     -0.22     -8.23     46.04      0.94
2024           246     52.44      0.93     -0.36    -21.97     39.82      0.94
2025           245     46.12      0.85     -0.84    -50.96     76.89      0.94
2026           239     42.26      0.77     -1.46   -131.35    142.39      0.93
Extra, points a night: index 11.06, before costs 1.93, t 0.65, slippage 4.00, charges 2.10, net -4.17

== futures, exit 09:20, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1652     49.27      0.74     -1.50   -612.87    609.82      0.90
2020           251     57.77      0.85     -0.76    -53.40    137.44      0.95
2021           246     56.91      1.03      0.16      7.33     29.99      0.94
2022           247     49.80      0.75     -1.63   -108.39    120.22      0.95
2023           227     48.46      0.72     -1.89    -59.65     79.12      0.87
2024           246     47.97      0.70     -1.78    -95.08     95.76      0.94
2025           231     40.26      0.60     -2.71   -122.55    124.52      0.88
2026           204     41.67      0.63     -2.25   -181.14    177.19      0.79
Extra, points a night: index 10.81, before costs 2.21, t 0.78, slippage 2.00, charges 11.62, net -11.41

== futures, exit 09:20, slippage 2.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1652     47.88      0.70     -1.76   -720.22    716.94      0.90
2020           251     56.97      0.81     -1.00    -69.71    141.14      0.95
2021           246     55.28      0.97     -0.19     -8.65     36.38      0.94
2022           247     48.99      0.72     -1.87   -124.44    132.49      0.95
2023           227     47.58      0.66     -2.35    -74.40     91.27      0.87
2024           246     45.93      0.66     -2.08   -111.07    109.71      0.94
2025           231     38.53      0.56     -3.04   -137.56    138.81      0.88
2026           204     39.71      0.61     -2.41   -194.40    191.39      0.79
Extra, points a night: index 10.81, before costs 2.21, t 0.78, slippage 4.00, charges 11.62, net -13.41

== futures, exit 09:16, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1652     49.27      0.71     -1.72   -672.69    669.31      0.90
2020           251     53.39      0.75     -1.27    -88.37    139.04      0.95
2021           246     56.91      0.94     -0.39    -16.35     32.73      0.94
2022           247     53.85      0.78     -1.48    -92.12    103.49      0.95
2023           227     47.14      0.64     -2.53    -76.25     92.13      0.87
2024           246     48.37      0.72     -1.64    -84.29     86.13      0.94
2025           231     40.69      0.63     -2.51   -108.17    109.40      0.88
2026           204     42.65      0.58     -2.68   -207.14    205.10      0.79
Extra, points a night: index 10.09, before costs 1.09, t 0.40, slippage 2.00, charges 11.62, net -12.53

== futures, exit 09:16, slippage 2.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1652     48.18      0.67     -1.99   -780.04    776.47      0.90
2020           251     52.59      0.71     -1.51   -104.68    142.75      0.95
2021           246     56.10      0.88     -0.76    -32.33     44.32      0.94
2022           247     53.44      0.74     -1.73   -108.18    115.07      0.95
2023           227     46.70      0.59     -3.02    -91.00    104.27      0.87
2024           246     45.12      0.68     -1.95   -100.27    100.24      0.94
2025           231     39.83      0.59     -2.86   -123.19    124.15      0.88
2026           204     41.67      0.56     -2.85   -220.39    218.55      0.79
Extra, points a night: index 10.09, before costs 1.09, t 0.40, slippage 4.00, charges 11.62, net -14.53

== futures, exit 09:30, slippage 1.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1651     48.27      0.76     -1.45   -615.32    610.80      0.90
2020           250     57.20      0.89     -0.59    -38.17    115.44      0.95
2021           246     53.66      1.01      0.04      2.16     28.40      0.94
2022           247     48.58      0.74     -1.76   -121.86    125.57      0.95
2023           227     46.26      0.74     -1.76    -61.19     88.46      0.87
2024           246     47.97      0.73     -1.56    -95.80     96.51      0.94
2025           231     42.42      0.65     -2.36   -116.12    121.01      0.88
2026           204     39.71      0.64     -2.20   -184.34    183.18      0.79
Extra, points a night: index 10.73, before costs 2.16, t 0.73, slippage 2.00, charges 11.63, net -11.47

== futures, exit 09:30, slippage 2.0 point an order ==
            trades     win %        PF    Sharpe  return %  max DD %     a day
All           1651     47.43      0.72     -1.70   -722.61    717.54      0.90
2020           250     56.40      0.84     -0.83    -54.42    119.06      0.95
2021           246     52.85      0.95     -0.29    -13.83     39.36      0.94
2022           247     48.18      0.71     -1.99   -137.91    137.84      0.95
2023           227     44.93      0.68     -2.19    -75.94    100.47      0.87
2024           246     46.34      0.69     -1.82   -111.79    109.95      0.94
2025           231     42.42      0.61     -2.66   -131.13    135.47      0.88
2026           204     38.73      0.62     -2.36   -197.60    196.32      0.79
Extra, points a night: index 10.73, before costs 2.16, t 0.73, slippage 4.00, charges 11.63, net -13.47

Data check, options against futures before costs, same nights:
  exit 09:20: 1645 nights, correlation 0.9986, median gap 3.05 points, 99th percentile 18.12
  exit 09:16: 1644 nights, correlation 0.9982, median gap 2.80 points, 99th percentile 20.73
  exit 09:30: 1645 nights, correlation 0.9988, median gap 2.85 points, 99th percentile 18.93
```

## Every buy minute against every sell minute

Asked on 30 December 2026, after the result above was known. `engine/overnight_grid.py`, workflow "Overnight time
grid" (GitHub Actions run 52797379367). Buy every minute from 15:00 to 15:29, sell every minute from 09:15 to 10:15:
30 x 61 = 1,830 pairs, each with options and futures, each at two slippage levels. Everything else is as above.

**No time pair is worth trading.**

- Futures: 0 of 1,830 pairs make money. The best is buy 15:04, sell 10:10, Sharpe -1.02.
- Options, 0.5 point slippage: 139 of 1,830 are above zero. The best is buy 15:07, sell 09:15: 1,713 trades, win rate
  55.93%, profit factor 1.09, Sharpe 0.39, return 137.61%, max drawdown 62.82%, 0.94 trades a day.
- That edge sits in the first print. Selling at 09:15, 24 of the 30 buy times are above zero; selling at 09:16, none.
- At 1 point of slippage the best pair's Sharpe is 0.08.
- Picked on 2020 to 2023 (buy 15:04, sell 09:53, Sharpe 0.74), it made -0.48 in 2024 to 2026.
- Luck check: giving each night a random direction and keeping the costs, the best of the 1,830 pairs reaches 0.33 or
  more in one run in twenty. The real best, 0.39, was matched in 3.6% of runs. That hints at a small move before costs,
  and does not make it tradable.

These days were already seen, and this is a search over them, so none of it is out of sample evidence.

## With a put bought 200 points lower

Asked on 30 December 2026: a stop order cannot act while the market is closed, so would a put cap the loss? Rules
fixed before the run. `engine/overnight_hedge.py`, workflow "Overnight trade with a put" (GitHub Actions run
52801322918). The base trade plus a long put 200 points below its strike, same expiry, with its own charges and
slippage. A night needs all three options, so both versions are compared on the same nights. Money is one lot.

**The put makes it worse.** It caps the bad nights and costs more than the trade earns. 0.5 point slippage an order:

| | 15:07 to 09:15, no put | with put | 15:20 to 09:20, no put | with put |
|---|---|---|---|---|
| Total trades | 1,711 | 1,711 | 1,713 | 1,713 |
| Win rate | 55.99% | 50.15% | 53.77% | 49.21% |
| Profit factor | 1.09 | 0.97 | 0.95 | 0.84 |
| Sharpe | 0.39 | -0.13 | -0.25 | -0.94 |
| Return | 135.40% | -32.50% | -107.36% | -263.35% |
| Max drawdown | 68.16% | 58.39% | 112.62% | 235.88% |
| Trades a day | 0.94 | 0.94 | 0.94 | 0.94 |
| Average winning night | Rs 3,599 | Rs 2,762 | Rs 4,663 | Rs 3,365 |
| Average losing night | Rs 4,219 | Rs 2,855 | Rs 5,693 | Rs 3,866 |
| Worst night | Rs 58,733 | Rs 31,768 | Rs 63,813 | Rs 22,194 |

- At 1 point slippage, with the put: Sharpe -0.81 (15:07) and -1.54 (15:20).
- The put alone lost about 1 point a night before costs (bought at about 64 points).
- Data check: with the put a night cannot lose more than 200 points plus what the position cost. No night broke this
  from 15:20 to 09:20. Three did from 15:07 to 09:15, so some first-minute prices do not line up with each other.
- Same days as above, already seen. Not out of sample evidence.
