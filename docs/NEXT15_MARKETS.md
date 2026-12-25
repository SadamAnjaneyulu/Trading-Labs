# The next 15 minutes: NQ, ES, BTC, Nifty, Bank Nifty, Sensex

**Run once on 25 December 2026** (https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51719405587).
Rules and code: `services/engine/engine/next15_markets.py`, committed before the run.
Rules and results in plain language: https://claude.ai/artifact/LGFozdN4SRcnPh3ZZmKGFQ

Asks, at every 5 minute close: will price be higher 15 minutes later, will that move be one way or back and forth,
how far will it move, and what followed eight "if X" events. Recent days of every market are kept unseen.

## Result

Days up to 30 June 2025 (NQ, ES, BTC) and 14 November 2024 (India). Later days are unread.

| Market | Up or down | One way or choppy | Size |
| --- | --- | --- | --- |
| NQ | no | no | **yes** (line) |
| ES | no | no | **yes** (line) |
| BTC | **yes** (trees), far below cost | **yes** (trees) | not proven |
| Nifty | no | no (trees missed the bar against the clock) | held, as in the earlier study |
| Bank Nifty | no | no | held, as in the earlier study |
| Sensex | no | no | beats both simple rules; short history, misses the bar against the clock |

- Size error (QLIKE) was about 14 to 16% under the best simple rule on NQ, ES and the Indian indices.
- BTC up: the tenth leaned up said 58% and got 57%; leaned down said 43% and got 44%. It also held started 5 minutes
  later. The average move in the leaned direction was under 0.01%, against a 0.10% round trip.
- X events that changed direction: only on BTC. After a sharp 15 minute drop the next 15 minutes closed up 58% of
  the time (usual 50%, 1,103 days), and after the first close under yesterday's low 59% (465 days), though price
  still fell on average in the second case.
- 16 of the 18 passing events are about size. BTC moved 1.8 to 1.9 times usual after breaking yesterday's high or low.
  NQ moved 0.78 times usual after first breaking the first 30 minutes' high. Nifty was quieter after the same (0.74)
  and after breaking yesterday's high (0.68).
- BTC has no paired market, so its passes had one check fewer. Ether and other coins were not tried. Two earlier
  studies had read BTC's later days for other questions.

## Checked on made-up data (`services/engine/tests/test_next15_markets.py`)

- No look ahead: replacing everything after a moment changes no input or event up to that moment.
- With no information at all (same volatility every day), nothing passed on three seeds of NQ and ES.
- With volatility that wanders, no direction result passed. Some size results did, which is expected: big moves
  follow big moves.

## A weak comparison in the earlier Nifty study

`next15_study.py` compared its forecasts only with the share counted one time of day at a time. That share is noisy,
so a fitted model can beat it with no information. On six sets of pure random walks of 1,200 days, "directional" got
a chance of luck under 0.025 in five and "up" in none. So its Bank Nifty and Sensex "directional" passes should not be
relied on. Its Nifty "up" gain was about three times what random data gave, and it later failed on newer days
(`FORECAST_CHECK.md`). This study adds a rival that knows only the clock, and reports the Indian results against it.
