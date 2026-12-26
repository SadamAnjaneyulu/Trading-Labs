---
name: code
description: Python strategy code for rules no built in test can hold. Use when the user gives code or a rule only code can express.
---

## Steps
1. If a built in test fits the rule, use test_idea and write no code.
2. get_example_code for the closest example. Write `strategy(bars, ex)` that returns a list of trades.
3. check_strategy_code. If it fails, read every error, change only the lines it names, and check again. After two fixes that still fail, stop and show the user the last errors.
4. run_python_strategy only after a passed check, with the same code.

## Rules for the code
- `bars` has ts, session_date, open, high, low, close and volume. Decide only from bars up to the signal bar, and enter at the next bar's open unless the user said otherwise.
- No shift(-1), centred windows, backward fills, or statistics over the whole column.
- Costs come from `ex`: point_value, contracts, cost_per_contract, slippage_points and fee_pct, as in the examples. Never type a cost in.
- Only numpy, pandas and math imports.
- Every trade has entry_time, exit_time (ISO text) and pnl.

## Mistakes to avoid
- Entering on the signal bar's close when the user meant the next bar, or the other way round. Ask when the words do not say.
- Rewriting the whole strategy to fix one error.
