# The next 15 minutes: NQ, ES, BTC, Nifty, Bank Nifty, Sensex

**Not run on real data yet.** Rules and code: `services/engine/engine/next15_markets.py`, committed before the first run.
Plain language rules: https://claude.ai/artifact/LGFozdN4SRcnPh3ZZmKGFQ

Asks, at every 5 minute close: will price be higher 15 minutes later, will that move be one way or back and forth,
how far will it move, and what followed eight "if X" events. Recent days of every market are kept unseen.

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
