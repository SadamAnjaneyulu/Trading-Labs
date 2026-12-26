---
name: checks
description: Out of sample checks on a finished run. Use when the user asks to validate, walk forward or run the checks.
---

## Steps
1. run_checks with the run id of a finished test.
2. A failed step stops the chain. Go past it only when the user says so, with go_past.
3. validate_strategy only when the user asks for it by name.

## Mistakes to avoid
- Opening held back days the user did not ask to read.
- Calling a rule robust because one step passed.
