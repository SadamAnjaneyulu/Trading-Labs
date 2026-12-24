# Can we say at 15:15 how Nifty will open tomorrow?

**The chance of up, down or flat passed its mark. It is not yet something to trade on.** Most of its edge over the usual
shares is in the first price printed at 9:15, and it has been weak since August 2026.

Run once, 24 December 2026: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51559518506
Learning days alone, run first: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51559206237
Rules and code: `services/engine/engine/forecasting/overnight_gap.py`, approved and committed before either run.

## Result

| Output | Verdict | Figures on the newer days |
| --- | --- | --- |
| Chance of up, down, flat | **pass** | Brier gain 0.0287 over the usual shares, 0.0314 over the day's return rule; luck under 0.1% |
| 5th and 95th percentiles | **pass, barely** | luck 4.7% against a 5% limit; below the 5th on 4.3% of days, above the 95th on 4.0% |
| Expected gap in points | **FAIL** | average miss 88.8 points against 87.2 for the usual gap |
| After the gap, does the day carry on or reverse | **neither shown** | 263 days, luck 14.9% |

- Gap: next session's first price against today's last price. Up is +0.20% or more, down is -0.20% or less.
- Brier: the squared error of the three chances. Gain is the rival's error less ours, so above zero is closer.
- Luck: the chance of a gain that large by accident.

## Days

- Learning: 1,177 sessions before 15 November 2024, 927 of them forecast from earlier days
  (2021-02-04 to 2024-11-13).
- Test: 350 sessions, 2025-07-10 to 2026-12-21: up 29.7%, flat 45.4%, down 24.9%.
- 18 November 2024 to 9 July 2025: inputs only. Nothing was scored there.
- Read: NIFTY spot and India VIX. No option price, no other index.

## What the learning days picked

| Chance | Brier | Percentiles | Pinball loss | Expected gap | Average miss, points |
| --- | --- | --- | --- | --- | --- |
| **logistic** | 0.6290 | **GARCH width** | 0.002871 | linear | 71.3 |
| LightGBM | 0.6351 | HAR width | 0.002888 | usual gap | 64.6 |
| usual shares | 0.6335 | quantile regression | 0.002938 | | |
| day's return rule | 0.6352 | usual percentiles | 0.003076 | | |

The expected gap was already worse than the usual gap on the learning days.

## Over time, up, down, flat against the usual shares

| Days | Count | Gain | Luck | Passes alone |
| --- | --- | --- | --- | --- |
| up to Aug 2025 | 35 | | | too few days |
| Sep 2025 to Mar 2026 | 139 | 0.0416 | under 0.1% | yes |
| Apr 2026 on | 176 | 0.0161 | 4.2% | no |

First half of the test days: gain 0.0437. Second half: 0.0136.

## Are the chances honest? (shown, not marked)

![Said against happened](gap_study_reliability.svg)

**No, the level is off.** It said "up" 45.8% of the time on average and up happened 29.7%. It said
"down" 17.9% and down happened 24.9%. It ranks days better than the usual shares do, but the
percentage itself should not be read as the true chance.

| Days | Count | Said | Happened | Brier | Reliability | Resolution | Uncertainty | Log loss | Calibration error |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| up, all | 350 | 45.8% | 29.7% | 0.2262 | 0.0282 | 0.0087 | 0.2088 | 0.645 | 16.8% |
| up, VIX calm | 228 | 44.0% | 25.0% | 0.2206 | 0.0362 | 0.0017 | 0.1875 | 0.634 | 19.0% |
| up, VIX normal | 98 | 48.2% | 34.7% | 0.2411 | 0.0230 | 0.0069 | 0.2266 | 0.675 | 14.5% |
| up, VIX wild | 24 | 53.3% | 54.2% | 0.2189 | 0.0147 | 0.0388 | 0.2483 | 0.629 | 6.7% |
| up, up to Aug 2025 | 35 | 43.4% | 20.0% | 0.2177 | 0.0588 | 0.0013 | 0.1600 | 0.628 | 23.4% |
| up, Sep 2025 to Mar 2026 | 139 | 45.4% | 27.3% | 0.2254 | 0.0329 | 0.0043 | 0.1986 | 0.643 | 18.0% |
| up, Apr 2026 on | 176 | 46.6% | 33.5% | 0.2286 | 0.0247 | 0.0158 | 0.2228 | 0.650 | 15.2% |
| flat, all | 350 | 36.3% | 45.4% | 0.2448 | 0.0193 | 0.0215 | 0.2479 | 0.681 | 13.5% |
| flat, VIX calm | 228 | 38.9% | 55.3% | 0.2737 | 0.0287 | 0.0032 | 0.2472 | 0.742 | 16.9% |
| flat, VIX normal | 98 | 33.4% | 31.6% | 0.2099 | 0.0083 | 0.0140 | 0.2163 | 0.609 | 5.7% |
| flat, VIX wild | 24 | 23.5% | 8.3% | 0.1125 | 0.0541 | 0.0169 | 0.0764 | 0.398 | 21.9% |
| flat, up to Aug 2025 | 35 | 38.3% | 60.0% | 0.2918 | 0.0471 | 0.0021 | 0.2400 | 0.780 | 21.7% |
| flat, Sep 2025 to Mar 2026 | 139 | 37.1% | 51.8% | 0.2591 | 0.0278 | 0.0161 | 0.2497 | 0.711 | 16.6% |
| flat, Apr 2026 on | 176 | 35.3% | 37.5% | 0.2241 | 0.0138 | 0.0226 | 0.2344 | 0.638 | 9.5% |
| down, all | 350 | 17.9% | 24.9% | 0.1867 | 0.0065 | 0.0056 | 0.1868 | 0.564 | 7.0% |
| down, VIX calm | 228 | 17.1% | 19.7% | 0.1582 | 0.0022 | 0.0042 | 0.1584 | 0.498 | 2.6% |
| down, VIX normal | 98 | 18.4% | 33.7% | 0.2436 | 0.0248 | 0.0001 | 0.2233 | 0.702 | 15.3% |
| down, VIX wild | 24 | 23.2% | 37.5% | 0.2247 | 0.0515 | 0.0553 | 0.2344 | 0.631 | 17.0% |
| down, up to Aug 2025 | 35 | 18.3% | 20.0% | 0.1626 | 0.0014 | 0.0030 | 0.1600 | 0.506 | 2.8% |
| down, Sep 2025 to Mar 2026 | 139 | 17.5% | 20.9% | 0.1558 | 0.0064 | 0.0156 | 0.1651 | 0.484 | 4.5% |
| down, Apr 2026 on | 176 | 18.1% | 29.0% | 0.2158 | 0.0174 | 0.0047 | 0.2058 | 0.639 | 10.9% |

## What is behind the pass (checked after the run)

These were not in the approved rules. The newer days had been scored by then, so they explain the result and prove
nothing new. No mark changed. Code: `engine/forecasting/overnight_gap_checks.py`, run:
https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51560277162

**1. It is mostly the first price.** The same forecast, scored against a later price:

| Gap measured to | Gain over usual shares | Luck | Second half | Up against down | Flat against not |
| --- | --- | --- | --- | --- | --- |
| first price at 9:15 (the approved gap) | 0.0287 | under 0.1% | 0.0136 | 0.60 | 0.64 |
| price at 9:20 | 0.0089 | 16.4% | -0.0104 | 0.55 | 0.66 |
| price at 9:30 | 0.0017 | 43.1% | -0.0159 | 0.56 | 0.68 |
| 9:15, from the 15:00 to 15:30 average | 0.0360 | under 0.1% | 0.0155 | 0.60 | 0.68 |

The last two columns are the chance a day that did it was ranked above a day that did not. 0.50 is no skill.

- Five minutes after the open the same forecast is no longer distinguishable from luck.
- Refitted on the learning days to aim at 9:20 or 9:30, a model still gains (0.0256 and 0.0283), but little in the
  second half (0.0047 and 0.0059).
- Calling flat or not flat is stronger than calling up or down.

**2. It is not the way the close used to be made.** NSE's official close was the average of the last 30 minutes, not the
last trade. Measuring the gap from that average does not remove the edge (last row above).

**3. It is weak since 3 August 2026**, when NSE's closing auction began
([NiftyTrader](https://www.niftytrader.in/markets/new-fo-closing-auction-rules-india-2026/),
[Tick2Trade](https://www.tick2trade.com/blogs/sebi-revises-nse-closing-auction-session-rules); secondary sources, the
NSE circular itself was not read):

| Days | Count | Gain | Luck |
| --- | --- | --- | --- |
| before 3 Aug 2026 | 257 | 0.0369 | under 0.1% |
| from 3 Aug 2026 | 93 | 0.0058 | 28.2% |

From that date the shares in Nifty stopped normal trading at 15:15 and closed by auction, so "today's last price" at
15:30 is no longer the same thing. Those sources say the timings were due to change again on 7 December 2026; whether
they did was not checked.

**4. No single input does much.** Rank correlation with the gap (1 would be a perfect match):

| Input | Learning days | Newer days |
| --- | --- | --- |
| from the open | +0.08 | +0.12 |
| from the last close | +0.03 | +0.04 |
| last 30 minutes | -0.02 | +0.00 |
| place in the day's range | +0.07 | +0.12 |
| movement against 22 days | -0.01 | +0.07 |
| this morning's gap | -0.05 | -0.08 |
| 5 day return | +0.03 | +0.08 |
| India VIX | +0.10 | -0.01 |
| India VIX change | -0.01 | +0.01 |
| days to the next session | +0.04 | +0.06 |

## What this does not show

- That money can be made. No trade was simulated and no cost was counted.
- Anything about the futures price, which is what would be traded. The spot index cannot be bought, and its first print
  can carry old prices for shares that have not traded yet. That is a likely reason for check 1, not a tested one.
- Why the edge was far larger on the newer days (gain 0.0287) than on the learning days (0.0045). I cannot
  explain it, which is a reason for doubt.
