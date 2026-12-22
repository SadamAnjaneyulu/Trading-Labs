# Redesign stage 1: trust

Approved on 22 Dec 2026 (full redesign, trust first). Design: idea, test, evidence, decision.
Later stages: result page with charts, five item menu, manual test form.

## Goal

A number on a strategy page can only come from a computation the site ran, and a past test can always be found.

## Scope

1. **Runs page** (`/app/runs`): every stored run, newest first, 25 to a page.
2. **Evidence is not typed.**
   - `saveStrategy` ignores backtest metrics, forward metrics and the numeric checks.
   - A validation run is attached from its run page: it fills the in sample metrics, DSR, PBO, walk forward efficiency,
     combinations searched. With more than one combination the user picks it; none is preselected. It marks out of sample
     contaminated when the window had been looked at before, and never marks it untouched: a run cannot show it was locked.
   - A backtest run, or a single run of AI written code, fills the metrics only. Its checks stay untested.
   - Attaching clears the checks that came from the earlier result, so a new result is never graded on old numbers.
   - A strategy with an imported trade list is refused, so its stored trades never disagree with its metrics.
   - Robustness can save PBO and the Reality Check percentile; the server recomputes them from the pasted returns.
   - Performance keeps filling metrics, DSR and top 5 share from an imported trade list.
3. **Point value is not the model's choice.** A run whose point value differs from the saved instrument, or from the
   published base value when none is saved, is refused with the right value in the message. Each run records where
   every execution setting came from.

## Not changed

Menu, gate thresholds, engine, metrics. Cost stress, cross market and locked out of sample remain the user's own
judgement: the code defines no pass rule for cost stress, so none is invented here.

## Limits

One lot size per instrument: NIFTY's earlier 75 lot is not modelled. Numbers typed before this change stay, labelled "no source recorded".
