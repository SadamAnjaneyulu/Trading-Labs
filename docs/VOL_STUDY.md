# Do volatility forecasts improve a strategy?

Report with charts: https://claude.ai/artifact/JNgicXkveyQRFPbodndE9u

**Result: no.** None of the six forecast rules passed the pass rule fixed before the run.

The rules are in `services/engine/engine/vol_study.py`, committed before any result was seen.
Run it again from Actions, "Volatility forecast study" (reads the lake, writes nothing).
First run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51175025128
Final run: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51178527619 (after a code review: the
opening range comparison now uses every day's range, every Sharpe uses one calendar, and the range predictors are
scored on the same days. No verdict changed.)

## Research ledger

| | |
| --- | --- |
| Hypothesis | A volatility forecast, used for size or to skip days, improves the 15 minute opening range breakout |
| Data | NIFTY and BANKNIFTY 5 minute bars, 2020-01-01 to 2024-11-14; scored from 2021-03-31 (897 days) |
| Tried | 10 rules on each instrument (6 forecast rules, 4 comparison rules), plus constant size |
| Held back days | Not read (from 2024-11-18) |
| Base check | Reproduces the app's run: 1,197 trades, win rate 41.69%, profit factor 0.749, net -8,51,895 |
| Decision | Add no more volatility models for sizing or skipping this breakout |

Count these as tries on NIFTY's in sample days: the app's own count does not know about them.

## What it found

* HAR's error on the next day's variance beats the month's and exponential averages on both indices. GARCH does not.
* HAR names the day calm, normal or wild correctly on 53% of NIFTY days; "same as today" scores 54%.
* NIFTY, after costs, Sharpe: constant -1.93; size by HAR -2.40, by GARCH -2.26; skip calm days -0.98 and -0.93;
  skip wild days -2.51 and -2.02.
* Skipping calm days gains about what the same skips at other times gain, and does not repeat on BANKNIFTY.
* A comparison rule (skip calm days by the month's average) did better, -0.37. It is one of ten rules, does not
  repeat on BANKNIFTY and still loses, so it is not a finding.
