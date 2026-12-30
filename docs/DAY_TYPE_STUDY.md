# Day type study: can the rest of the day's shape be told early?

**Result: no try passed. The shape of the rest of the day could not be told at 09:15 or 09:45 on any of the four.**
India's day shapes are close to a random walk's. BTC's are not: its days come back more often than chance, every year.

Rules fixed and committed before any day was scored (`services/engine/engine/day_type_study.py`, commit 7158c4c).
Dev run, once: https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51827093503
Newer days were not scored: the rules carry only tries that pass dev, and none did. The held back window stays unread.

## Research ledger

| | |
| --- | --- |
| Tries | 60 (8 or 9 per instrument and time), Holm over 84 with DAY_STUDY's 24 |
| Days scored | 1 Jul 2021 to 14 Nov 2024: NIFTY 832, BANKNIFTY 832, SENSEX 534 (stored from 2022), BTC 1,233 |
| Data quality | 2 India days had a filled minute; no BTC day did. India VIX from stored minute bars |
| Contamination | Dev days were read by DAY_STUDY for the trend question. Not independent evidence either way |
| Not read | 18 Nov 2024 to 9 Jul 2025, 10 Jul 2025 on (not needed), 1 Apr 2026 on |

## First: do day shapes differ from a random walk? (no model)

| | NIFTY | BANKNIFTY | SENSEX | BTC |
| --- | --- | --- | --- | --- |
| From 09:45: come back / middle / trend | 30 / 32 / 38% | 32 / 35 / 33% | 32 / 30 / 39% | 41 / 33 / 26% |
| Chi square (5.99 is the 5% point) | 9.8 | 1.6 | 7.3 | 40.8 |
| From 09:15: come back / middle / trend | 31 / 35 / 34% | 36 / 33 / 31% | 32 / 34 / 35% | 41 / 34 / 26% |
| Mean log 30 minute variance ratio (random walk: -0.04 India, -0.01 BTC) | -0.09 | -0.13 | -0.13 | -0.12 |
| ER to day size rank link (random walk 0.46) | 0.38 | 0.38 | 0.41 | 0.45 |
| ER today to ER yesterday | -0.03 | -0.05 | -0.04 | -0.02 |

- A random walk gives a third in each class by construction, so these shares are the market's own.
- BTC comes back on 41% of days and trends on 26%, in every year 2021 to 2024 (come back 36% to 45%).
- NIFTY and SENSEX trend slightly more than chance from 09:45 (38 to 39% against 33%). BANKNIFTY does not.
- 5 minute moves partly undo themselves within 30 minutes on all four (variance ratio below a random walk's,
  4 to 25 standard errors from 09:45). The random walk figure was simulated after the run, not by the study itself.
- The label is not a size proxy: shape is less tied to size than in a random walk.
- Shape does not persist: yesterday's shape says nothing about today's (rank links near 0).

## Requirement lock

| | |
| --- | --- |
| Objective | Tell at 09:15 or 09:45 whether the rest of the session will trend, sit in the middle, or come back |
| Instruments | NIFTY, BANKNIFTY, SENSEX (stored 1 minute spot bars), BTC (Binance perpetual, UTC day) |
| Label | ER of the rest of the day: distance from the price at the decision time to the close, over the high to low after it |
| Classes | Cut at the 1/3 and 2/3 points of a driftless random walk's ER with the same minutes left, so a random walk gives a third each |
| Why this label | ER does not change when every move is scaled, so it is shape, not size. Size is already forecast (DAY_STUDY, MODEL_FIX) |
| Decision times | 09:15 and 09:45 (BTC 00:00 and 00:30 UTC) |
| Hypotheses | H1 early drive, H2 opening shock, H3 compression (narrow range days), H4 shape regime (Kalman filter on past variance ratios), H5 option positioning (gamma, pin strike, expiry, Client options), H6 overnight ES, H7 weekday, ALL in a logistic line and in boosted trees |
| Models | Multinomial logistic line, ridge 10; boosted trees (100, depth 2, rate 0.05, 20 a leaf). No tuning |
| Rivals | Past class shares; a simple rule (09:15: shares after yesterday's class; 09:45: shares by third of the first 30 minutes' ER) |
| Fitting | Walk forward, refit every 20 days on earlier days only, from 250 days |
| Score | Multiclass log loss |
| Pass | Beats both rivals overall, beats past shares in both halves, worst one sided Newey West chance under 5% after Holm over every try plus the 24 tries of DAY_STUDY |
| Noise floor | Labels shuffled in 20 day blocks, 100 times, every logistic variant refitted: best gain under no link at all |
| Trade check | First 30 minute range breakout held to the close, by third of P(trend) minus P(come back); and a switch (breakout in the trend third, fade in the come back third). Cost 0.053% a round trip in India, 0.10% on BTC |
| Dev days | Scored 1 Jul 2021 to 14 Nov 2024. Already read by DAY_STUDY for the same question: not independent |
| Newer days | 10 Jul 2025 to 31 Mar 2026, scored from 11 Aug 2025, only for tries that pass dev. Read before by MODEL_FIX for other questions: reused, not unseen |
| Never read | 18 Nov 2024 to 9 Jul 2025, and 1 Apr 2026 on |
| Exclusions | No direction call, no deep models, no tuning on scored days |

## Hypotheses (gain in log loss over the past shares; above 0 is better)

| | Hypothesis and mechanism | Best gain seen | Verdict |
| --- | --- | --- | --- |
| H1 | Early drive: the first 30 minutes' shape, range and variance ratio carry on | -0.000 (BTC) | FAIL everywhere |
| H2 | Opening shock: a big gap or VIX above HAR's move makes a one way day | -0.003 | FAIL |
| H3 | Compression: a narrow range day (NR7) comes before a trend day | -0.003 | FAIL |
| H4 | Shape regime: a Kalman filter on past variance ratios tracks a slow regime | -0.000 | FAIL: there is no persistence to track |
| H5 | Option gamma, pin strike, expiry, Client options (NIFTY, BANKNIFTY) | -0.006 | FAIL |
| H6 | Overnight ES move | -0.000 (SENSEX) | FAIL |
| H7 | Weekday | +0.005 (BTC, 09:15) | FAIL after correction (raw chance 10%), but above every shuffle |
| ALL | Every input, logistic line and boosted trees | -0.005 to -0.09 | FAIL: about 20 inputs on 250 to 400 days overfit |

Noise floor (best logistic gain under shuffled labels, 95% point): about +0.002 to +0.011 in India and +0.0004 to
+0.0008 on BTC. Every India best sat inside it. BTC's weekday gain (+0.004 to +0.005) beat all 100 shuffles at both
times, so it is the one lead, though it fails the pass rule.

## Trade check: 30 minute breakout held to the close (information, no try passed)

| | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day |
| --- | --- | --- | --- | --- | --- | --- | --- |
| NIFTY, all days | 340 | 46% | 0.95 | -0.28 | -3.1% | 14.2% | 0.98 |
| NIFTY, trend third | 79 | 52% | 1.45 | 2.16 | +5.7% | 3.6% | 1.00 |
| BANKNIFTY, all days | 342 | 43% | 0.94 | -0.37 | -5.6% | 11.8% | 0.98 |
| BANKNIFTY, trend third | 38 | 34% | 0.86 | -0.96 | -1.3% | 3.6% | 1.00 |
| SENSEX, all days | 72 | 43% | 0.75 | -1.77 | -4.2% | 7.5% | 0.97 |
| BTC, all days | 1,173 | 45% | 0.81 | -1.35 | -240.7% | 314.7% | 1.00 |
| BTC, switch (fade in the come back third) | 756 | 47% | 1.09 | 0.45 | +63.0% | 59.6% | 0.64 |

Returns are sums of percent per trade after cost. NIFTY's trend third and BANKNIFTY's point opposite ways on small
samples: noise, not an edge. On BTC the breakout loses because days come back; fading it on every day grossed about
0.105% a trade, against a 0.10% round trip.

## What it is useful for

- Sizing: keep the size forecast (DAY_STUDY, MODEL_FIX). Shape adds nothing to it.
- Strategy choice: no morning reading picks trend days in India, so a style switch has no basis yet.
- Stop style: India days move like a random walk in shape, so stops and targets in volatility units fit them.
  BTC days come back more than chance, so targets inside the day's range suit BTC better than breakouts.

## What could be fake

- BTC's come back share is far outside chance and steady by year, but a UTC day is an arbitrary window.
- The weekday lead is one of 60 tries; it beat its shuffles but not the corrected bar.
- India's slight trend excess from 09:45 is 2 of 3 indices and small.

## Next tests (each needs your yes and its own rules first)

1. BTC fade with resting limit orders (maker fees near 0.02% a side): the gross edge is about the taker cost, so
   cost decides it. Newer BTC days are reused for every question, so this needs forward paper trading.
2. BTC weekday and weekend shapes, fixed in advance, on forward days only.
3. Option premium: does Nifty's implied move exceed the move that follows (the earlier proposal)?
