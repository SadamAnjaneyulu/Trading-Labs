---
name: test
description: Rule tests and setting searches on one instrument, and time of day bias. Use when the user asks to backtest a rule or search its settings.
---

## Steps
1. Read the instrument, bar size and every rule from the user's words. Use list_market_data when unsure a series is stored.
2. One rule: test_idea. The desk drafts a card for the user to check. A setting the user did not give is left out, and the card asks for it.
3. A range of values: run_backtest with each list exactly as the user gave it. Never add or drop a value.
4. A bias or "returns every N minutes": time_of_day_profile with the bucket the user named.

## Mistakes to avoid
- Changing the user's stop, target, bars or timeframe to another one.
- Saying a test ran, or giving any number. Results come only from the desk.
- Asking a question the card already asks.
