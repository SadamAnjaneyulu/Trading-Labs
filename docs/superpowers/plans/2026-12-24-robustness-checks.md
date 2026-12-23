# Two new robustness checks: implementation plan

**Goal:** add the two checks the site lacks, for the daily edge search.
**Spec:** the "Spec to approve" table in the plan doc (https://claude.ai/artifact/5CSEHwkzr7xYoQueFivbkX):
"The settings one step either side also make money after costs" and
"The same rule, unchanged, makes money after costs on the other two".
**Architecture:** one new module, `services/engine/engine/robustness.py`. It returns rows in the shape `checks.py`
already uses. The site's gated tests are not changed.

## Constraints

- Only sessions up to `is_end` are read. Held back days are never read.
- "Makes money after costs" means net P&L above 0 on those sessions.
- One step: the next value in the searched grid (the same spacing past the edge). A version tested alone: 10% of the
  value, whole numbers at least 1, a clock time one bar.
- One setting changes at a time. Every neighbour must make money. Every other index must make money.
- A check that could not be measured is never a pass.

## Tasks

- [ ] Tests for `neighbours`, `nearby_settings`, `other_indices` in `tests/test_robustness.py`, seen failing.
- [ ] `robustness.py` until they pass.
- [ ] A short section in `docs/METHODOLOGY.md`, full engine tests, draft PR.

Signatures:

    neighbours(template, params, grid=None, bar_minutes=1) -> list[tuple[str, object, dict]]
    nearby_settings(template, params, bars, ex, is_end, grid=None) -> {checks, status, note, rows}
    other_indices(template, params, others: {name: (Bars, Execution)}, is_end) -> {checks, status, note, rows}
