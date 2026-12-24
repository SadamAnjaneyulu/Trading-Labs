# Do the site's forecasts hold on newer days?

**Range and size forecasts held. The 15 minute up chance and the during-the-day update failed.**

Run once, 24 December 2026: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51527014796
Rules and code: `services/engine/engine/forecasting/check.py`, committed before the run.

## What was checked

- The forecasts exactly as the site runs them. Everything fitted or counted uses days before 18 November 2024.
- NIFTY spot and India VIX, 10 July 2025 to 22 December 2026: 359 stored sessions, 355 with full bars, all scored.
- 18 November 2024 to 9 July 2025 was read as inputs only. Nothing was scored or summarised on those days.
- No other index and no option price was read.

## Result

| Forecast | Verdict |
| --- | --- |
| 9:15 levels | pass |
| 9:15 size of day | pass |
| Calm / normal / wild | pass |
| During-the-day update | **FAIL** |
| 15 min size | pass |
| 15 min up chance | **FAIL** |
| Touch odds, within 60 minutes | pass |
| Touch odds, by 15:30 | pass |
| Rescaled 15 min up chance | does not replace the current one |

## Levels

| 9:15 level | Said | Happened | Verdict |
| --- | --- | --- | --- |
| reaches +2 SD | 2.2% | 2.3% | pass |
| reaches +1 SD | 18.0% | 22.3% | pass |
| reaches -1 SD | 33.0% | 33.5% | pass |
| reaches -2 SD | 8.5% | 5.6% | pass |
| closes within 1 SD | 71.8% | 70.4% | pass |
| closes within 2 SD | 95.0% | 94.6% | pass |

| During the day, pooled 10:15 to 14:15 | Said | Happened | Verdict |
| --- | --- | --- | --- |
| reaches +2 SD | 3.5% | 3.8% | pass |
| reaches +1 SD | 22.6% | 23.0% | pass |
| reaches -1 SD | 25.5% | 26.7% | pass |
| reaches -2 SD | 5.7% | 4.5% | pass |
| closes within 1 SD | 73.6% | 73.6% | pass |
| closes within 2 SD | 95.8% | 94.9% | pass |

| 15 minute range | Said | Happened | Verdict |
| --- | --- | --- | --- |
| ends within 1 SD | 72.7% | 74.1% | pass |
| ends within 2 SD | 95.1% | 95.7% | pass |

## Against rivals

Gain is the rival's error less the site's, so above zero means the site was closer. Luck is the chance of a gain this
large by accident.

| Comparison | Gain | Luck | Needed | Verdict |
| --- | --- | --- | --- | --- |
| 9:15 size against India VIX | +0.0365 | 3.8% | under 5% | pass |
| 9:15 size against yesterday | +0.0427 | under 0.1% | under 5% | pass |
| 9:15 size against last month | +0.0717 | under 0.1% | under 5% | pass |
| During the day against keeping 9:15 | +0.0050 | 39.9% | under 5%, both halves | **FAIL** |
| 15 min size against the recent move rule | +0.0422 | under 0.1% | under 1% | pass |
| 15 min size against the today's move rule | +0.0281 | under 0.1% | under 1% | pass |
| 15 min up against the usual share | +0.0002 | 15.4% | under 2.5%, both halves | **FAIL** |
| Touch odds within 60 minutes against the past share | +0.0123 | under 0.1% | under 5% for both spans | pass |
| Touch odds by 15:30 against the past share | +0.0146 | under 0.1% | under 5% for both spans | pass |
| Rescaled up chance against the current one | +0.0001 | 9.1% | under 5% | **FAIL** |

**The constant on the 9:15 size (checked after the run, after a review asked).** For the size comparison above, the check
multiplied the card's 9:15 variance by 1.04, a constant measured on days before the lock. The rivals are rescaled as
their study did it, but the card itself does not apply that constant. Without it, on the same days, the gain over India
VIX is +0.0361 with luck 3.5% (with it: +0.0365 and 3.8%). No verdict changes, on all days or in either period.
([run](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51552231594))

Typical day range on calm, normal and wild days: 0.7% (146 days), 0.8% (93), 1.2% (116).

Worst band of touch odds against what happened: 3.6 points within 60 minutes, 2.0 points by 15:30.

The two simple rules the update had already failed to beat, shown and not marked. Half: gain +0.0073, luck 18%, Best: gain -0.0002, luck 51%.

## By period (shown, not marked)

The verdict is on all days together. "Up to Aug 2025" has 35 days, too few to mark.

| Forecast | Sep 2025 to Mar 2026 (141 days) | Apr 2026 on (179 days) |
| --- | --- | --- |
| 9:15 levels | pass | **FAIL** |
| 9:15 size of day | **FAIL** | **FAIL** |
| Calm / normal / wild | pass | pass |
| During-the-day update | pass | **FAIL** |
| 15 min size | **FAIL** | pass |
| 15 min up chance | **FAIL** | **FAIL** |
| Touch odds, within 60 minutes | **FAIL** | pass |
| Touch odds, by 15:30 | pass | pass |

What changed inside those:

- Apr 2026 on: the +1 SD level was reached on 24.6% of days against 18.0% said. The size of day beat India VIX by no more than luck (16%). The during-the-day update was worse than keeping the 9:15 number.
- Sep 2025 to Mar 2026: the size of day beat India VIX, but not beyond luck (6.5%, needed under 5%). The 15 min size beat the today's-move rule with luck 1.2%, needed 1%. The 60 minute touch odds had one band off by 5.1 points, needed 5.0.

## Calibration (shown, not marked)

![Said against what happened](forecast_check_reliability.svg)

Bands with fewer than 100 forecasts are left out of the chart. Reliability: lower is better. Resolution: higher is better.

| Forecast | Count | Brier | Reliability | Resolution | Uncertainty | Log loss | Calibration error |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 15 min up | 23754 | 0.2502 | 0.0004 | 0.0001 | 0.2500 | 0.6935 | 1.9 points |
| 15 min up, rescaled | 23754 | 0.2501 | 0.0003 | 0.0000 | 0.2500 | 0.6933 | 1.6 points |
| touch odds within 60 minutes | 12780 | 0.1796 | 0.0006 | 0.0391 | 0.2181 | 0.5371 | 2.4 points |
| touch odds by 15:30 | 12780 | 0.1834 | 0.0002 | 0.0356 | 0.2189 | 0.5463 | 1.3 points |

| 15 min up, by day size | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| calm | 9767 | 52.0% | 49.6% | 0.2501 | 2.4 points |
| normal | 6221 | 52.1% | 50.8% | 0.2503 | 2.3 points |
| wild | 7766 | 51.8% | 50.1% | 0.2502 | 1.7 points |

| 15 min up, by hour | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| 9:00 | 2128 | 50.9% | 50.8% | 0.2503 | 1.1 points |
| 10:00 | 4259 | 51.6% | 50.4% | 0.2495 | 1.1 points |
| 11:00 | 4251 | 52.0% | 49.2% | 0.2507 | 3.0 points |
| 12:00 | 4251 | 52.3% | 51.1% | 0.2502 | 1.4 points |
| 13:00 | 4256 | 52.3% | 49.7% | 0.2504 | 2.7 points |
| 14:00 | 4255 | 52.1% | 49.7% | 0.2499 | 2.4 points |
| 15:00 | 354 | 52.0% | 46.3% | 0.2517 | 5.7 points |

| Touch odds within 60 minutes, by day size | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| calm | 5256 | 31.0% | 32.4% | 0.1789 | 2.3 points |
| normal | 3348 | 31.0% | 32.6% | 0.1805 | 2.7 points |
| wild | 4176 | 31.0% | 31.4% | 0.1798 | 2.8 points |

| Touch odds within 60 minutes, from | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| 09:20 | 2130 | 34.0% | 33.2% | 0.1792 | 2.8 points |
| 10:00 | 2130 | 31.8% | 32.9% | 0.1810 | 2.9 points |
| 11:00 | 2130 | 31.0% | 34.1% | 0.1856 | 3.8 points |
| 12:00 | 2130 | 30.9% | 32.7% | 0.1883 | 2.1 points |
| 13:00 | 2130 | 28.9% | 30.4% | 0.1754 | 1.4 points |
| 14:00 | 2130 | 29.5% | 29.6% | 0.1681 | 3.0 points |

| Touch odds by 15:30, by day size | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| calm | 5256 | 32.8% | 33.0% | 0.1821 | 2.4 points |
| normal | 3348 | 32.8% | 31.3% | 0.1799 | 1.9 points |
| wild | 4176 | 32.8% | 32.5% | 0.1880 | 1.5 points |

| Touch odds by 15:30, from | Count | Said | Happened | Brier | Calibration error |
| --- | --- | --- | --- | --- | --- |
| 09:20 | 2130 | 33.9% | 34.2% | 0.1888 | 1.2 points |
| 10:00 | 2130 | 33.5% | 34.4% | 0.1874 | 2.4 points |
| 11:00 | 2130 | 33.2% | 33.2% | 0.1910 | 0.8 points |
| 12:00 | 2130 | 32.1% | 31.8% | 0.1818 | 1.5 points |
| 13:00 | 2130 | 31.8% | 30.7% | 0.1787 | 1.2 points |
| 14:00 | 2130 | 32.3% | 30.0% | 0.1730 | 2.6 points |

The up chance has a Brier score of 0.2502, no better than always saying 50%. The rescaling fitted before the lock
(a = 0.023, b = 0.567) pulls it towards even and still does not qualify.

## Limits

- One index. These days had been read by trade tests, though no forecast had been measured on them.
- The rivals learned day by day from newer days while the site's forecasts stayed frozen. That is the harder test for
  the site. Whether the update would beat a frozen 9:15 number was not tested, and the run is not being repeated to find out.
- Passing here says the size of a move was judged well. It says nothing about direction, option premiums or profit.
- These days now count as used for these forecasts. A rebuilt forecast can only be checked fairly on days from now on.
