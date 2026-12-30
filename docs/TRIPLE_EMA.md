# The Triple EMA crossover on five index markets

`services/engine/engine/ema_study.py`, run with the "Triple EMA study" workflow.

The rules are D. Borole's, "A Triple EMA Trend Following Strategy on the NIFTY 50 Index" (preprint, 3 December 2026).
The paper reports results before costs, on the index, on the days the rules were built on (2015 to 15 May 2026).

## Rules, fixed before any result (30 December 2026)

| | |
| --- | --- |
| Markets | Nifty, Bank Nifty, Sensex, ES, NQ. Signal bars of 60 and 15 minutes: ten tests, all reported |
| Signal | Long when 2 x EMA5(close) - EMA5(EMA5(close)) crosses above the 3 bar average of EMA3(open) and the close is above EMA5(close). Short is the mirror |
| Orders | Open of the first 1 minute bar after the signal bar closes. An opposite signal reverses. Target 2% of the entry price. No stop. Held overnight |
| India | 09:15 to 15:30. On the index before costs, then on the near month future after costs, moved to the next month at 15:20 on expiry day |
| ES, NQ | Nearly 24 hours (17:00 to 16:00 Chicago), bars counted from 17:00, back-adjusted front contract |
| Costs | India: today's futures charges, Rs 20 an order, 1 point of slippage an order. ES, NQ: $5.14 a round trip, 0.5 point a fill. Both also with doubled slippage |
| Size | Position equals the account, no leverage, no compounding. The paper adds lots as money grows |
| Days | 2020 to 24 December 2026, or from the first stored day. Days after 15 May 2026, which the paper never saw, are shown apart |

Every day in this range had already been seen by earlier studies. Days after 24 December 2026 are not read.

## Result

Run once on 30 December 2026 on the stored data (GitHub Actions run 52795464657). **All ten tests lose after costs.**

| After costs | Trades | Win % | Profit factor | Sharpe | Return % | Max drawdown % | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| NIFTY 60m | 1663 | 32.83 | 0.95 | -0.28 | -29.26 | 38.52 | 0.91 |
| NIFTY 15m | 6458 | 25.47 | 0.68 | -3.38 | -389.56 | 363.15 | 3.53 |
| BANKNIFTY 60m | 1642 | 33.31 | 0.93 | -0.34 | -47.75 | 61.67 | 0.90 |
| BANKNIFTY 15m | 6340 | 26.77 | 0.80 | -2.00 | -278.20 | 263.86 | 3.47 |
| SENSEX 60m | 526 | 33.65 | 0.95 | -0.21 | -7.49 | 22.53 | 0.60 |
| SENSEX 15m | 1974 | 27.51 | 0.75 | -1.95 | -80.12 | 81.44 | 2.23 |
| ES 60m | 4883 | 28.53 | 0.84 | -1.65 | -139.60 | 138.44 | 3.75 |
| ES 15m | 20087 | 26.23 | 0.76 | -4.69 | -421.36 | 424.97 | 15.43 |
| NQ 60m | 4788 | 30.49 | 0.96 | -0.43 | -47.57 | 57.93 | 3.68 |
| NQ 15m | 20180 | 29.75 | 0.93 | -1.29 | -149.00 | 150.44 | 15.50 |

Slippage: 1 point an order in India, 0.5 point a fill for ES and NQ. A loss above 100% means the whole account was
lost and more had to be added.

| Index, before costs | PF, 2020 to 2026 | Sharpe | PF after 15 May 2026 |
| --- | --- | --- | --- |
| NIFTY 60m | 1.32 | 1.43 | 0.72 |
| NIFTY 15m | 1.13 | 1.05 | 0.90 |
| BANKNIFTY 60m | 1.23 | 0.99 | 0.73 |
| BANKNIFTY 15m | 1.16 | 1.25 | 0.99 |
| SENSEX 60m | 1.18 | 0.78 | 0.80 |
| SENSEX 15m | 1.08 | 0.63 | 0.91 |

- **The paper's numbers reproduce on Nifty.** 60 minute: win rate 36.3% (paper 36.3%), profit factor 1.32 (1.37),
  about 247 trades a year (247). 15 minute: 32.3% (32.6%), 1.13 (1.15), about 960 (957).
- **Before costs the rule made money on the three Indian indices.** After costs on futures it did not.
- **After the paper's last day it lost even before costs**, in all six Indian tests. That is only seven months, so it
  is a warning and not proof.
- **ES and NQ show nothing to begin with.** Adding the costs back, the average trade is about zero or below. Only the
  nearly 24 hour session was tested, not the US day session.
- **The Sensex futures numbers cannot be trusted:** about half the trades had no stored futures price. Nifty lost 4% of
  trades that way and Bank Nifty 8%.

### Every year and slippage

```
Run 2026-12-30 16:49. Days after 2026-12-24 are not read.
######## NIFTY: index 2020-01-01 to 2026-12-24, 82 futures contracts

== NIFTY 60 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1728     36.28      1.32      1.43    149.36     11.31      0.95     15.38
2020            242     35.54      1.30      1.47     29.95     11.31      0.92     13.62
2021            252     41.27      1.45      2.10     29.60      4.90      0.97     18.12
2022            262     37.02      1.30      1.41     23.23      7.32      1.01     15.42
2023            224     39.29      1.83      2.84     28.78      3.26      0.86     25.03
2024            255     32.55      1.35      1.47     20.02      5.88      0.97     18.65
2025            230     34.35      1.29      1.14     14.69      6.48      0.88     15.25
2026            263     34.22      1.04      0.21      3.10     13.37      1.02      3.06
to May26       1556     36.70      1.39      1.67    162.65     11.31      0.93     19.13
after           172     32.56      0.72     -1.88    -13.29     14.23      1.08    -18.49

== NIFTY 60 minute, near month future after costs, slippage 1 a order ==
65 of 1728 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1663     32.83      0.95     -0.28    -29.26     38.52      0.91     -4.38
2020            241     33.20      1.01      0.08      1.60     13.84      0.92      0.85
2021            251     37.05      1.04      0.21      2.98      9.24      0.96      1.18
2022            262     32.06      0.91     -0.51     -8.66     19.76      1.01     -5.53
2023            207     35.27      1.21      0.90      8.57      6.93      0.80      8.59
2024            255     31.37      0.98     -0.10     -1.41      9.16      0.97     -1.05
2025            219     31.05      0.82     -0.99    -10.51     13.04      0.84    -11.79
2026            228     29.82      0.74     -1.52    -21.83     29.84      0.89    -23.10
to May26       1526     33.49      1.00     -0.01     -0.66     22.53      0.91     -0.27
after           137     25.55      0.42     -4.40    -28.60     28.64      0.86    -50.13

== NIFTY 60 minute, near month future after costs, slippage 2 a order ==
65 of 1728 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1663     32.47      0.91     -0.47    -48.49     52.73      0.91     -6.45
2020            241     32.78      0.98     -0.14     -2.93     14.37      0.92     -1.21
2021            251     37.05      1.00     -0.02     -0.26     10.01      0.96     -0.89
2022            262     32.06      0.88     -0.69    -11.81     22.29      1.01     -7.60
2023            207     33.82      1.15      0.66      6.29      7.62      0.80      6.50
2024            255     31.37      0.95     -0.27     -3.67      9.64      0.97     -3.12
2025            219     30.59      0.79     -1.16    -12.36     14.03      0.84    -13.87
2026            228     29.39      0.72     -1.65    -23.76     31.21      0.89    -25.16
to May26       1526     33.16      0.96     -0.20    -18.73     33.96      0.91     -2.35
after           137     24.82      0.41     -4.55    -29.76     29.79      0.86    -52.18

== NIFTY 15 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6724     32.27      1.13      1.05    115.05     14.46      3.68      2.82
2020            961     32.15      1.13      1.16     26.95     14.46      3.65      3.32
2021            942     34.29      1.24      2.16     29.30      5.20      3.61      4.87
2022            934     33.40      1.17      1.43     25.10     11.14      3.59      4.66
2023            920     35.33      1.31      2.61     24.49      5.20      3.54      5.09
2024           1000     30.20      0.99     -0.08     -1.06     16.49      3.77     -0.17
2025            989     31.04      1.02      0.12      1.62      6.81      3.77      0.23
2026            978     29.86      1.07      0.53      8.64     16.17      3.79      2.13
to May26       6102     32.51      1.15      1.20    122.63     14.46      3.66      3.40
after           622     29.90      0.90     -0.99     -7.58     16.44      3.89     -2.91

== NIFTY 15 minute, near month future after costs, slippage 1 a order ==
266 of 6724 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6458     25.47      0.68     -3.38   -389.56    363.15      3.53    -12.10
2020            961     26.74      0.79     -2.22    -55.93     63.06      3.65     -6.08
2021            942     28.45      0.82     -2.07    -30.20     35.80      3.61     -5.24
2022            934     27.62      0.74     -2.83    -52.59     55.47      3.59     -9.68
2023            846     24.11      0.60     -4.73    -46.80     49.05      3.25    -10.50
2024            999     24.02      0.59     -4.87    -69.30     69.66      3.77    -16.31
2025            930     24.09      0.53     -5.54    -66.05     66.81      3.55    -17.59
2026            846     22.93      0.59     -4.18    -68.70     69.15      3.29    -19.85
to May26       5968     25.80      0.70     -3.12   -335.47    313.99      3.58    -10.90
after           490     21.43      0.41     -7.36    -54.09     55.08      3.08    -26.71

== NIFTY 15 minute, near month future after costs, slippage 2 a order ==
266 of 6724 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6458     24.74      0.64     -3.96   -462.43    438.32      3.53    -14.13
2020            961     25.91      0.74     -2.89    -73.61     78.26      3.65     -8.11
2021            942     27.81      0.76     -2.86    -42.17     46.42      3.61     -7.27
2022            934     26.87      0.69     -3.39    -63.57     65.20      3.59    -11.71
2023            846     22.70      0.55     -5.53    -55.81     57.56      3.25    -12.53
2024            999     23.32      0.55     -5.42    -77.92     78.19      3.77    -18.33
2025            930     23.55      0.50     -6.08    -73.67     74.32      3.55    -19.61
2026            846     22.70      0.56     -4.56    -75.68     75.68      3.29    -21.87
to May26       5968     25.03      0.66     -3.72   -404.26    384.02      3.58    -12.93
after           490     21.22      0.39     -7.76    -58.17     59.04      3.08    -28.72
######## BANKNIFTY: index 2020-01-01 to 2026-12-24, 78 futures contracts

== BANKNIFTY 60 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1784     37.22      1.23      0.99    143.67     33.40      0.98     28.00
2020            238     43.70      1.31      1.21     45.80     33.40      0.90     46.97
2021            287     37.98      1.45      2.20     41.89      6.95      1.10     51.17
2022            268     34.70      1.18      0.97     19.36     12.52      1.03     27.31
2023            235     35.32      1.27      1.11     13.65     11.05      0.90     26.03
2024            240     38.33      1.28      1.25     18.75      6.13      0.92     37.66
2025            258     39.15      1.12      0.60      7.19     10.05      0.98     13.85
2026            258     31.78      0.97     -0.17     -2.96     21.97      1.00     -7.59
to May26       1618     38.01      1.28      1.17    158.62     33.40      0.97     36.50
after           166     29.52      0.73     -1.69    -14.95     24.34      1.04    -54.86

== BANKNIFTY 60 minute, near month future after costs, slippage 1 a order ==
142 of 1784 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1642     33.31      0.93     -0.34    -47.75     61.67      0.90    -18.43
2020            237     41.35      1.07      0.32     12.13     39.51      0.90     13.92
2021            286     35.31      1.11      0.66     12.71     10.82      1.10     15.17
2022            268     30.60      0.92     -0.47     -9.48     21.00      1.03    -13.36
2023            221     29.41      0.86     -0.67     -7.70     13.05      0.85    -15.16
2024            156     33.97      0.73     -1.35    -14.53     15.35      0.60    -47.75
2025            255     33.33      0.78     -1.33    -15.01     17.56      0.97    -33.12
2026            219     28.77      0.72     -1.56    -25.88     35.21      0.85    -68.85
to May26       1515     33.99      0.97     -0.16    -20.78     44.08      0.91     -9.46
after           127     25.20      0.47     -3.52    -26.97     32.40      0.80   -125.44

== BANKNIFTY 60 minute, near month future after costs, slippage 2 a order ==
142 of 1784 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1642     33.19      0.92     -0.40    -56.38     67.08      0.90    -20.50
2020            237     41.35      1.06      0.27     10.08     39.82      0.90     11.86
2021            286     35.31      1.10      0.57     11.03     11.06      1.10     13.10
2022            268     30.60      0.91     -0.54    -10.95     21.48      1.03    -15.43
2023            221     29.41      0.85     -0.76     -8.74     13.97      0.85    -17.23
2024            156     33.33      0.72     -1.41    -15.16     15.92      0.60    -49.78
2025            255     32.94      0.77     -1.42    -15.98     18.48      0.97    -35.20
2026            219     28.77      0.71     -1.61    -26.66     35.77      0.85    -70.92
to May26       1515     33.86      0.95     -0.22    -28.96     48.41      0.91    -11.53
after           127     25.20      0.46     -3.57    -27.42     32.75      0.80   -127.49

== BANKNIFTY 15 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6942     32.80      1.16      1.25    182.43     24.70      3.80      9.82
2020            923     35.21      1.18      1.44     53.36     24.70      3.51     13.68
2021            993     33.43      1.21      1.94     38.24      9.23      3.80     13.32
2022            982     31.26      1.19      1.84     34.76     10.46      3.78     13.41
2023            998     31.56      1.07      0.65      8.60      9.90      3.84      3.61
2024           1017     30.88      1.03      0.24      3.88     12.30      3.85      1.81
2025           1029     33.82      1.15      1.25     16.97     10.57      3.93      8.71
2026           1000     33.60      1.18      1.51     26.62      6.93      3.89     14.76
to May26       6288     32.79      1.17      1.34    183.24     24.70      3.77     10.92
after           654     32.87      0.99     -0.09     -0.81      8.73      4.11     -0.78

== BANKNIFTY 15 minute, near month future after costs, slippage 1 a order ==
602 of 6942 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6340     26.77      0.80     -2.00   -278.20    263.86      3.47    -19.67
2020            922     30.69      0.93     -0.75    -24.98     32.82      3.51     -7.12
2021            993     28.30      0.86     -1.56    -32.94     37.35      3.80    -12.02
2022            982     25.25      0.82     -2.08    -42.14     48.64      3.78    -16.05
2023            926     24.19      0.59     -4.71    -61.98     64.69      3.56    -29.58
2024            649     24.35      0.65     -3.34    -42.83     44.10      2.48    -32.96
2025           1023     25.42      0.69     -3.47    -47.14     50.15      3.90    -25.38
2026            845     28.76      0.83     -1.55    -26.19     32.88      3.29    -18.59
to May26       5841     26.50      0.81     -1.91   -250.07    245.64      3.51    -18.55
after           499     29.86      0.67     -3.66    -28.14     30.71      3.14    -32.83

== BANKNIFTY 15 minute, near month future after costs, slippage 2 a order ==
602 of 6942 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            6340     26.55      0.78     -2.22   -310.57    296.46      3.47    -21.69
2020            922     30.48      0.91     -0.98    -32.80     38.95      3.51     -9.14
2021            993     28.20      0.84     -1.82    -38.62     42.72      3.80    -14.05
2022            982     25.15      0.80     -2.33    -47.40     53.21      3.78    -18.07
2023            926     23.54      0.57     -5.00    -66.24     68.61      3.56    -31.60
2024            649     24.04      0.63     -3.52    -45.42     46.63      2.48    -34.97
2025           1023     25.42      0.67     -3.73    -50.93     53.71      3.90    -27.40
2026            845     28.52      0.82     -1.72    -29.15     35.04      3.29    -20.61
to May26       5841     26.30      0.79     -2.14   -280.69    275.79      3.51    -20.57
after           499     29.46      0.65     -3.86    -29.88     32.29      3.14    -34.84
######## SENSEX: index 2022-09-01 to 2026-12-24, 43 futures contracts

== SENSEX 60 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1034     36.17      1.18      0.78     46.92     13.01      0.92     34.36
2022             91     34.07      1.06      0.31      1.47      9.76      1.05     11.17
2023            217     40.09      1.28      1.03     12.64     10.06      0.83     38.63
2024            249     33.73      1.10      0.45      6.33      8.32      0.95     22.66
2025            227     37.00      1.45      1.63     21.18      8.28      0.87     71.41
2026            250     35.20      1.07      0.33      5.29     12.07      0.97     17.09
to May26        874     36.50      1.27      1.07     56.01     13.01      0.90     48.88
after           160     34.38      0.80     -1.20     -9.09     10.43      1.01    -45.00

== SENSEX 60 minute, near month future after costs, slippage 1 a order ==
508 of 1034 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All             526     33.65      0.95     -0.21     -7.49     22.53      0.60    -11.41
2023             15     33.33      1.08      0.15      0.24      1.69      0.15     11.67
2024             95     37.89      1.21      0.61      5.63      4.71      0.36     48.66
2025            189     35.45      1.11      0.46      4.67     10.72      0.72     16.37
2026            227     30.40      0.77     -1.33    -18.03     24.28      0.88    -61.20
to May26        380     35.00      1.16      0.55     15.77     11.07      0.53     31.80
after           146     30.14      0.53     -3.33    -23.26     23.41      0.92   -123.88

== SENSEX 60 minute, near month future after costs, slippage 2 a order ==
508 of 1034 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All             526     33.46      0.94     -0.25     -8.90     23.43      0.60    -13.53
2023             15     33.33      1.06      0.12      0.19      1.72      0.15      9.53
2024             95     37.89      1.20      0.58      5.37      4.72      0.36     46.47
2025            189     34.92      1.09      0.41      4.18     10.85      0.72     14.25
2026            227     30.40      0.76     -1.37    -18.63     24.72      0.88    -63.29
to May26        380     34.74      1.14      0.51     14.76     11.49      0.53     29.68
after           146     30.14      0.53     -3.38    -23.65     23.80      0.92   -125.97

== SENSEX 15 minute, index, before costs ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            4169     31.90      1.08      0.63     36.58     14.85      3.68      6.14
2022            318     32.70      0.94     -0.55     -2.34      9.55      3.66     -3.75
2023            909     34.10      1.29      2.37     22.22      5.32      3.50     15.35
2024            988     30.47      0.98     -0.20     -2.58     17.65      3.73     -1.69
2025           1004     31.67      1.06      0.52      6.59      7.67      3.83      4.44
2026            950     31.26      1.09      0.71     12.69     13.76      3.68     10.57
to May26       3566     32.02      1.11      0.89     43.98     14.85      3.67      8.80
after           603     31.18      0.91     -0.85     -7.40     16.44      3.77     -9.63

== SENSEX 15 minute, near month future after costs, slippage 1 a order ==
2195 of 4169 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1974     27.51      0.75     -1.95    -80.12     81.44      2.23    -32.50
2023             74     25.68      0.71     -1.42     -3.11      3.58      0.73    -29.03
2024            350     32.57      1.01      0.04      0.49      8.57      1.33      0.61
2025            744     25.94      0.65     -3.43    -37.79     38.76      2.84    -42.12
2026            806     26.92      0.72     -2.63    -39.71     42.59      3.12    -38.32
to May26       1456     28.16      0.80     -1.38    -45.25     47.53      2.01    -25.37
after           518     25.68      0.60     -4.34    -34.87     36.58      3.24    -52.54

== SENSEX 15 minute, near month future after costs, slippage 2 a order ==
2195 of 4169 trades had no futures price and are left out
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            1974     27.36      0.73     -2.07    -85.20     86.25      2.23    -34.53
2023             74     25.68      0.70     -1.52     -3.34      3.68      0.73    -31.06
2024            350     32.57      0.99     -0.04     -0.43      9.11      1.33     -1.44
2025            744     25.81      0.64     -3.58    -39.64     40.57      2.84    -44.15
2026            806     26.67      0.71     -2.76    -41.79     44.31      3.12    -40.34
to May26       1456     27.95      0.79     -1.49    -48.98     50.94      2.01    -27.40
after           518     25.68      0.59     -4.50    -36.22     37.88      3.24    -54.57
######## ES: 2021-12-28 to 2026-12-23

== ES 60 minute, future after costs, slippage 0.5 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            4883     28.53      0.84     -1.65   -139.60    138.44      3.75     -1.45
2021             17     23.53      0.41     -9.42     -1.09      1.22      4.25     -3.04
2022            984     28.86      0.86     -1.42    -36.78     45.81      3.78     -1.47
2023            986     26.57      0.77     -2.58    -34.45     35.64      3.79     -1.50
2024            983     25.94      0.81     -2.06    -24.48     29.73      3.75     -1.30
2025            956     30.44      0.82     -1.99    -28.49     29.45      3.66     -1.82
2026            957     31.03      0.90     -0.95    -14.32     18.51      3.75     -1.13
to May26       4280     28.32      0.84     -1.65   -123.71    128.64      3.74     -1.38
after           603     30.02      0.83     -1.70    -15.90     18.80      3.82     -1.96

== ES 60 minute, future after costs, slippage 1 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            4883     26.89      0.75     -2.72   -233.94    228.29      3.75     -2.45
2021             17     17.65      0.32    -11.28     -1.44      1.53      4.25     -4.04
2022            984     27.85      0.78     -2.32    -60.93     66.86      3.78     -2.47
2023            986     24.75      0.65     -4.18    -57.54     58.10      3.79     -2.51
2024            983     24.11      0.71     -3.51    -42.68     47.23      3.75     -2.31
2025            956     28.35      0.74     -3.01    -43.89     44.60      3.66     -2.82
2026            957     29.68      0.83     -1.80    -27.45     30.46      3.75     -2.13
to May26       4280     26.66      0.74     -2.75   -210.04    208.28      3.74     -2.38
after           603     28.52      0.76     -2.52    -23.90     25.99      3.82     -2.97

== ES 15 minute, future after costs, slippage 0.5 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All           20087     26.23      0.76     -4.69   -421.36    424.97     15.43     -1.10
2021             69     20.29      0.21    -54.97     -4.09      4.18     17.25     -2.83
2022           4061     26.84      0.76     -5.00   -123.36    124.02     15.62     -1.22
2023           4016     24.90      0.70     -6.09    -89.16     89.60     15.45     -0.97
2024           4050     24.44      0.73     -4.87    -70.54     76.20     15.46     -0.94
2025           3970     27.30      0.79     -4.11    -69.76     69.86     15.21     -1.11
2026           3921     27.82      0.79     -3.85    -64.46     68.53     15.38     -1.22
to May26      17604     26.13      0.75     -4.73   -377.27    377.03     15.39     -1.06
after          2483     26.94      0.77     -4.41    -44.10     48.37     15.72     -1.35

== ES 15 minute, future after costs, slippage 1 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All           20087     22.92      0.60     -8.61   -808.40    810.44     15.43     -2.10
2021             69     15.94      0.13    -73.77     -5.53      5.53     17.25     -3.83
2022           4061     23.81      0.62     -8.75   -222.98    223.29     15.62     -2.22
2023           4016     20.54      0.51    -11.71   -182.66    181.83     15.45     -1.97
2024           4050     20.52      0.55     -9.53   -145.27    148.63     15.46     -1.94
2025           3970     24.61      0.65     -7.62   -133.87    133.79     15.21     -2.12
2026           3921     25.33      0.66     -6.83   -118.08    120.05     15.38     -2.22
to May26      17604     22.73      0.59     -8.77   -731.43    731.45     15.39     -2.06
after          2483     24.24      0.64     -7.43    -76.97     79.14     15.72     -2.35
######## NQ: 2021-12-28 to 2026-12-23

== NQ 60 minute, future after costs, slippage 0.5 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            4788     30.49      0.96     -0.43    -47.57     57.93      3.68     -1.49
2021             17     35.29      1.30      4.50      0.41      0.56      4.25      4.04
2022            972     30.56      0.91     -0.97    -30.65     40.07      3.74     -3.42
2023            974     28.95      0.95     -0.56     -9.37     19.64      3.75     -1.41
2024            975     28.92      1.00      0.04      0.63     16.55      3.72      0.23
2025            929     32.51      1.02      0.16      3.10     14.99      3.56      0.83
2026            921     31.60      0.95     -0.51    -11.68     24.66      3.61     -3.79
to May26       4211     30.33      0.97     -0.26    -25.38     53.77      3.68     -0.22
after           577     31.72      0.85     -1.53    -22.19     27.24      3.65    -10.78

== NQ 60 minute, future after costs, slippage 1 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All            4788     29.97      0.93     -0.67    -74.96     81.71      3.68     -2.49
2021             17     35.29      1.22      3.26      0.31      0.63      4.25      3.04
2022            972     30.45      0.88     -1.21    -38.38     45.72      3.74     -4.42
2023            974     28.34      0.91     -0.96    -16.31     24.68      3.75     -2.41
2024            975     28.21      0.97     -0.26     -4.50     20.05      3.72     -0.78
2025            929     31.54      0.99     -0.05     -1.05     15.86      3.56     -0.18
2026            921     31.38      0.93     -0.66    -15.02     26.73      3.61     -4.80
to May26       4211     29.78      0.95     -0.52    -50.78     70.62      3.68     -1.22
after           577     31.37      0.84     -1.66    -24.18     29.17      3.65    -11.78

== NQ 15 minute, future after costs, slippage 0.5 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All           20180     29.75      0.93     -1.29   -149.00    150.44     15.50     -1.27
2021             60     30.00      0.71     -7.17     -1.18      1.87     15.00     -3.21
2022           4088     30.31      0.89     -2.12    -67.41     70.83     15.72     -2.03
2023           4101     28.55      0.89     -1.99    -37.41     41.82     15.77     -1.39
2024           4018     29.24      1.00     -0.03     -0.64     15.07     15.34     -0.03
2025           4054     29.06      0.92     -1.56    -30.87     33.71     15.53     -1.88
2026           3859     31.67      0.97     -0.52    -11.50     24.23     15.13     -0.95
to May26      17719     29.54      0.93     -1.29   -131.12    137.00     15.49     -1.15
after          2461     31.25      0.94     -1.32    -17.88     23.97     15.58     -2.14

== NQ 15 minute, future after costs, slippage 1 a fill ==
             trades     win %        PF    Sharpe  return %  max DD %     a day pts/trade
All           20180     28.81      0.88     -2.26   -263.79    264.71     15.50     -2.27
2021             60     30.00      0.64     -9.12     -1.54      2.18     15.00     -4.21
2022           4088     29.35      0.84     -3.11    -99.79    100.96     15.72     -3.04
2023           4101     27.12      0.82     -3.49    -66.43     67.09     15.77     -2.39
2024           4018     28.12      0.93     -1.06    -21.65     28.20     15.34     -1.03
2025           4054     28.29      0.87     -2.45    -48.97     48.97     15.53     -2.89
2026           3859     31.28      0.94     -1.14    -25.41     35.19     15.13     -1.95
to May26      17719     28.51      0.87     -2.30   -237.44    238.12     15.49     -2.15
after          2461     31.00      0.91     -1.93    -26.35     31.23     15.58     -3.14
```
