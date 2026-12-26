// Written by scripts/build-skills.mjs from agent-skills/*/SKILL.md. Edit those files, then run `npm run skills`.
export const SKILL_BODIES: Record<string, { description: string; body: string }> = {
  "bulk": {
    "description": "Thousands of tests at once on GitHub Actions. Use when the user asks for every combination or a mass test.",
    "body": "## Steps\n1. start_bulk_backtest with every idea and value list exactly as the user gave them.\n2. Say the number of combinations before it starts. get_bulk_backtest reads it later.\n\n## Mistakes to avoid\n- Dropping combinations to make a run smaller. Say the size and let the user decide."
  },
  "checks": {
    "description": "Out of sample checks on a finished run. Use when the user asks to validate, walk forward or run the checks.",
    "body": "## Steps\n1. run_checks with the run id of a finished test.\n2. A failed step stops the chain. Go past it only when the user says so, with go_past.\n3. validate_strategy only when the user asks for it by name.\n\n## Mistakes to avoid\n- Opening held back days the user did not ask to read.\n- Calling a rule robust because one step passed."
  },
  "code": {
    "description": "Python strategy code for rules no built in test can hold. Use when the user gives code or a rule only code can express.",
    "body": "## Steps\n1. If a built in test fits the rule, use test_idea and write no code.\n2. get_example_code for the closest example. Write `strategy(bars, ex)` that returns a list of trades.\n3. check_strategy_code. If it fails, read every error, change only the lines it names, and check again. After two fixes that still fail, stop and show the user the last errors.\n4. run_python_strategy only after a passed check, with the same code.\n\n## Rules for the code\n- `bars` has ts, session_date, open, high, low, close and volume. Decide only from bars up to the signal bar, and enter at the next bar's open unless the user said otherwise.\n- No shift(-1), centred windows, backward fills, or statistics over the whole column.\n- Costs come from `ex`: point_value, contracts, cost_per_contract, slippage_points and fee_pct, as in the examples. Never type a cost in.\n- Only numpy, pandas and math imports.\n- Every trade has entry_time, exit_time (ISO text) and pnl.\n\n## Mistakes to avoid\n- Entering on the signal bar's close when the user meant the next bar, or the other way round. Ask when the words do not say.\n- Rewriting the whole strategy to fix one error."
  },
  "code_files": {
    "description": "Stored code files. Use when the user asks to save, open or edit code.",
    "body": "## Steps\n1. save_strategy_code with the name the user gave.\n2. read_strategy_code before any edit.\n3. edit_strategy_code makes a new version. The old one stays."
  },
  "compare": {
    "description": "Correlation, lead and lag between two series. Use when the user compares two instruments.",
    "body": "## Steps\n1. compare_series with both instruments and the bar size the user named.\n2. Say which one leads and by how many bars, and that correlation is of returns."
  },
  "gates": {
    "description": "The desk's pass and fail gates. Use when the user asks to see or change them.",
    "body": "## Steps\n1. get_gates to show them.\n2. set_gates only with the values the user gave, after they say yes."
  },
  "jobs": {
    "description": "Long runs in the queue. Use when the user asks about a job.",
    "body": "## Steps\n1. estimate_run before a long run, then submit_job.\n2. get_job with the job id. cancel_job only when the user asks."
  },
  "lock": {
    "description": "The held back days lock of an instrument. Use only when the user asks to see or move it.",
    "body": "## Steps\n1. The first test on an instrument sets its held back days. set_oos_lock only when the user asks to move them, with the date or length they gave.\n2. Say that moving the start earlier opens days that were held back, and that a result on them is then no longer unseen.\n\n## Mistakes to avoid\n- Moving the lock so a result looks better."
  },
  "ml": {
    "description": "Classic machine learning models. Use when the user asks to train or test a model.",
    "body": "## Steps\n1. train_ml_model with a linear, logistic, tree or gradient boosted model only.\n2. Features use past bars only.\n\n## Mistakes to avoid\n- Any deep or transformer model. Say plainly it is not used here."
  },
  "options": {
    "description": "Backtests of buying the at the money call or put on a Nifty or Bank Nifty opening range break. Use for any option trade the user asks about.",
    "body": "## Steps\n1. test_option_idea for buying the at the money call or put on a Nifty or Bank Nifty opening range break. It is the only option trade that can be tested.\n2. Selling options, spreads, straddles, strangles or strikes away from the money cannot be tested yet. Say so plainly, and never draft the buy instead.\n3. A card the user pasted back is their rule. The desk reads it, so ask nothing about it.\n4. get_option_idea with the run id when the user asks for the result.\n\n## Mistakes to avoid\n- Asking lettered questions about settings the card already shows.\n- Reading \"calls only\" as calls and puts."
  },
  "paper": {
    "description": "Paper trading books. Use when the user asks about paper trading.",
    "body": "## Steps\n1. list_paper_books, or create_paper_book with the name the user gave.\n2. paper_order only after the user says yes to that order in this chat."
  },
  "prop": {
    "description": "Prop firm evaluation rules. Use when the user names a prop firm or a funded account.",
    "body": "## Steps\n1. list_rule_sets to find the firm's stored rules.\n2. run_funded_lab with those rules. Never guess a rule the store does not have."
  },
  "results": {
    "description": "Earlier runs and their trades. Use when the user names a run or asks about the last one.",
    "body": "## Steps\n1. list_research_runs to find a run, get_research_run to read it, get_run_trades for its trades.\n2. rerun_research_run only when the user asks.\n\n## Mistakes to avoid\n- Comparing runs that held back different days."
  },
  "strategies": {
    "description": "Saved strategies. Use when the user asks to save, list or open one.",
    "body": "## Steps\n1. save_strategy only when the user asks, with their name for it.\n2. get_strategy by the name the user used."
  },
  "study": {
    "description": "Studies of how a market behaves, with no entry or exit. Use for ranges, volatility, day shapes and what follows a condition.",
    "body": "## Steps\n1. series_stats for ranges and volatility; study_condition for what happens after a condition.\n2. Say how many days or events the study counted.\n\n## Mistakes to avoid\n- Calling a pattern an edge. A study has no costs and no trades."
  },
  "test": {
    "description": "Rule tests and setting searches on one instrument, and time of day bias. Use when the user asks to backtest a rule or search its settings.",
    "body": "## Steps\n1. Read the instrument, bar size and every rule from the user's words. Use list_market_data when unsure a series is stored.\n2. One rule: test_idea. The desk drafts a card for the user to check. A setting the user did not give is left out, and the card asks for it.\n3. A range of values: run_backtest with each list exactly as the user gave it. Never add or drop a value.\n4. A bias or \"returns every N minutes\": time_of_day_profile with the bucket the user named.\n\n## Mistakes to avoid\n- Changing the user's stop, target, bars or timeframe to another one.\n- Saying a test ran, or giving any number. Results come only from the desk.\n- Asking a question the card already asks."
  }
};
