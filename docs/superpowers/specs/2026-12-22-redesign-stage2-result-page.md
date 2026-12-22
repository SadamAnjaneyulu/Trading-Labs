# Redesign stage 2: result page

Part of the full redesign approved on 22 Dec 2026. Follows the "Result" screen of the design.

## Goal

Opening a stored run shows what happened, proof that it ran, the charts and the checks, without asking the agent.

## Run page, top to bottom

1. One factual line: how many versions lose money, in and out of sample. No ranking, no "best".
2. Proof (run id, rows read, fingerprints) and the settings used with their source.
3. Attach to a strategy, or make a new strategy from the run.
4. The stored table and parameter plots, as before.
5. **One combination**, chosen by the user (the first is shown until then):
   - profit and loss, drawdown, monthly returns and how trades ended, rebuilt from the stored request;
   - a line saying whether the rebuilt trades, Sharpe and return equal the stored ones;
   - the checks, with the user's gate limits: pass, fail, not run, or the user's judgement.

## Rules kept

- A validation's charts stop at the in sample end, so showing them is not another look at out of sample.
- No new metric. Checks with no engine value say "not run".
- Charts are for template backtests and validations. Runs of AI written code say why they have none.

## Left for stage 4

"Change and test again" and the Run buttons beside missing checks need the manual test form.
