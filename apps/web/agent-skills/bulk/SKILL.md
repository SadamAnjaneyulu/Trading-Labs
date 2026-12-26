---
name: bulk
description: Thousands of tests at once on GitHub Actions. Use when the user asks for every combination or a mass test.
---

## Steps
1. start_bulk_backtest with every idea and value list exactly as the user gave them.
2. Say the number of combinations before it starts. get_bulk_backtest reads it later.

## Mistakes to avoid
- Dropping combinations to make a run smaller. Say the size and let the user decide.
