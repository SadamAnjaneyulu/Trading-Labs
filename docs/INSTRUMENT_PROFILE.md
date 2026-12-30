# Instrument profile

How NIFTY, BANKNIFTY, SENSEX, ES and NQ have behaved: by year, weekday, calendar month, week, time of day, expiry and release day, plus how they move together. It describes the past. It tests no trading rule and passes nothing.

Code and exact definitions: `services/engine/engine/instrument_profile.py`. Run: the "Instrument profile" workflow, or `python -m engine.instrument_profile out.json` with the lake settings.

- Data is the lake's 1 minute bars up to 24 December 2026 (India) and 23 December 2026 (ES, NQ). Earlier studies already read those days, so no unseen day is opened.
- Nothing is written to the lake. The log holds summaries only, as gzip and base64 between `PROFILE BEGIN` and `PROFILE END`.
- Weekday and month averages carry a luck figure (label shuffles). Most differences between weekdays are expected to be luck.
- The straddle figures are before costs and measure decay. They are not a trading result.
