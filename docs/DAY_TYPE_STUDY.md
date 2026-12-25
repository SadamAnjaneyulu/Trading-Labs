# Day type study: can the rest of the day's shape be told early?

Status: rules fixed and committed before any day was scored (`services/engine/engine/day_type_study.py`).
Results: pending the first run.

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
