# Research playbook

How the desk turns an idea into a strategy you can trust, which tool answers which question, how each known bias is handled, and what is built now versus planned. The principle behind all of it: searching widely is fine, choosing without accounting for the search is not. A strategy earns trust by surviving attempts to break it, not by a high backtest number.

## 1. The research lifecycle

| Stage | Goal | Data it may touch | Tools | Leaves the stage when |
| --- | --- | --- | --- | --- |
| Idea | Write the hypothesis, the mechanism and what would prove it wrong | None | Strategy registry (hypothesis, mechanism, falsification fields) | The rules are exact enough to code |
| Discovery | Find out whether anything is there; search parameters freely | In sample only | `time_of_day_profile`, `study_condition`, `run_backtest` with `end` at the in sample end, `run_python_strategy` | You freeze one or a few candidates on in sample evidence |
| Validation | Try to break the frozen candidates | In sample, plus the locked out of sample once | `validate_strategy`: deflated Sharpe, PBO, walk forward, cost stress, Monte Carlo, regimes; then the out of sample columns | Your gates pass on evidence, not on missing values |
| Paper | Observe real future data with no changes | New data only | Live page (Sharpe retention against the backtest) | Enough forward trades to judge |
| Live | Trade small, keep measuring | New data | Live page, evaluation simulator for prop accounts | Ongoing |

Rules that keep the stages honest:

- **Locked days stay shut.** Once an instrument has a lock, the agent, API and MCP validate inside the days before it. The locked days open only through the gated tests.
- **The split is yours.** Every validation asks for `is_end`. Pick it before you look at results and keep it fixed for the idea.
- **Out of sample is looked at once.** The desk logs every look at an out of sample window per series. A second look at an overlapping window is reported as `CONTAMINATED OOS`, because whatever you changed after the first look was fitted to it. A contaminated window can still show a failure; it can no longer prove a success.
- **Every modification is an experiment.** Each run lands in the research ledger with its grid and dataset, so the true number of trials behind a result is on record.

## 2. Which tool answers which question

| Your question | Tool | What to read |
| --- | --- | --- |
| Is there a bias at certain times of day, for example every 5 minutes? | `time_of_day_profile`, group `time_of_day` | Flagged buckets (false discovery rate across all buckets), then whether each kept its sign out of sample |
| Does a weekday behave differently? | `time_of_day_profile`, group `weekday` | Same as above |
| Is this candidate's result real or an artifact of how it was measured? | `honesty_checks`, before `run_checks` opens the held back days | Return kept under next open stop fills, whether the confirmation era beats the random rule, share of positive months |
| Does anything happen on NIFTY or SENSEX expiry days? | `expiry_audit` first, then the study per era | Whether the expiry weekday changed inside the span |
| What does price do after a setup (a gap, a big bar, a level)? | `study_condition` | Difference from normal, the chance it is luck after every try on the instrument, and whether both halves and each year agree |
| Does a rule based idea make money over a grid? | `run_backtest` (in sample dates only) | Seven desk metrics for every combination; look for broad regions, not single peaks |
| Is the best of my grid real or luck from searching? | `validate_strategy` | Deflated Sharpe per row (null best Sharpe from the grid's own spread), PBO |
| Does choosing parameters on the past work on the next period? | `validate_strategy` with `walk_forward` | Walk forward efficiency, positive test folds, stitched test metrics, how often the pick changes |
| Does the edge survive worse costs? | `validate_strategy` or `score_trades` with `extra_costs` | Profit factor and Sharpe at each extra cost level |
| How bad could the drawdown be with the same trades in another order? | `monte_carlo_runs` on either tool | Reshuffled drawdown at the 95th and 99th percentile against the actual one; bootstrap chance of a loss |
| Does it only work in one kind of market? | `validate_strategy` with `regime_lookback` | Trades and profit factor by volatility tercile and by trend |
| Does it hold out of sample? | `validate_strategy` out of sample columns | Out of sample metrics of the frozen candidates, read once |
| Can I pass a prop firm evaluation with it? | Prop sim page | Pass rate, failure reasons, cost per funded account, payouts |
| My idea does not fit a template | `check_strategy_code`, then `run_python_strategy` (with `PARAMS` and a `params` grid to search and validate it like a template) | Same metrics and, with `is_end`, the same validation; read the code, since the checks catch common look ahead, not every bug |
| I have trades from another platform | `score_trades`, or the Performance page | Same metrics with the split |

## 3. Biases and how the desk handles them

| Bias or risk | What goes wrong | How it is handled | Status |
| --- | --- | --- | --- |
| Selection bias from mass search | The best of many tries looks good by chance | Deflated Sharpe with trials = combinations and the null spread taken from the grid's own Sharpes; PBO by combinatorial cross validation | Built |
| Data snooping across ideas | Many ideas tested on the same history | Research ledger counts every run and every result reports the search size on its series (optionally deflating the Sharpe for all of it); a server enforced out of sample lock per series; out of sample contamination counter per series; White's Reality Check on the Robustness page | Built (Reality Check not yet in the API) |
| Curve fitting | Parameters tuned to noise | Walk forward inside in sample, PBO, cost stress, regime split; read neighbouring combinations for a plateau | Built (plateau view is manual) |
| Multiple testing in pattern studies | 78 five minute slots will show a few "significant" ones by luck | Benjamini Hochberg false discovery rate across all buckets, out of sample sign check | Built |
| Look ahead in templates | Using a bar's close to trade at its open | Entries fill at the next bar's open; signals use only earlier bars; regime labels use only earlier sessions (tested) | Built |
| Look ahead in AI written code | Code can read future rows | `check_strategy_code`: static scan for unsafe calls and look ahead patterns, plus a truncation test (rerun on data cut before evenly spaced sessions, earlier trades must not change). Runs are refused without a passed check; results stay marked AI written | Built |
| Irreproducible results | A number nobody can get again cannot be trusted | Every run stores data, code, request and result hashes and both build commits; `rerun_research_run` proves a match | Built |
| Intrabar ambiguity | OHLC cannot say whether the stop or the target hit first | You choose stop first, target first or skip; ambiguous bars are counted per combination | Built |
| Costs and slippage | Edge disappears after fees | Round trip cost and slippage per fill are required inputs; cost stress at your levels | Built |
| Path luck | One lucky order of trades hides the real drawdown risk | Monte Carlo reshuffle and bootstrap | Built |
| Trade concentration | A handful of trades makes the whole result | Top 1, 5 and 10 trade share in the Performance and in `score_trades` | Built (not yet in `validate_strategy`) |
| Regime dependence | Works only in calm or trending markets | Volatility terciles and trend sign per session | Built (two regime types) |
| Survivorship bias | Testing only today's surviving stocks | Not relevant to continuous futures; needs point in time universes for equities | Planned with equities (stage 3) |
| Short history | Too few trades to judge | Trade counts on every row; PSR and DSR use the real number of days | Built |

## 4. Markets and horizons

| | Intraday | Swing (days to weeks) | Investing (months) |
| --- | --- | --- | --- |
| Index futures (MNQ, MES, NIFTYFUT, SENSEXFUT) | Supported: templates with `intraday: true`, time of day studies, prop evaluations | Supported with `intraday: false` and daily or resampled bars; overnight gaps are in the data | Not a target |
| Commodity futures (MGC) | Supported | Supported | Not a target |
| Equities | Planned (stage 3) | Planned: corporate actions, survivorship free universes, cross sectional tests | Planned: factor and rebalancing tests |
| Options | Planned (stage 4): the lake already has an options chain layout | Planned: spread pricing from chain snapshots, Greeks, realistic fills | Planned |

## 5. Stages of the build

1. **Research API and validation (this stage).** API and MCP for any AI, docked agent on every page, in and out of sample validation with walk forward, PBO, deflated Sharpe, cost stress, Monte Carlo, regimes, time of day studies, out of sample contamination tracking.
2. **Harder checks.** Automatic look ahead test for AI written code (built), run fingerprints and reruns (built), Reality Check and trade concentration inside `validate_strategy`, parameter plateau heatmaps, entry delay stress (fill one bar later), a page that lists the research ledger.
3. **Equities.** Daily equity data with corporate actions, point in time universes for survivorship free tests, cross sectional and portfolio level backtests, swing and investing horizons.
4. **Options.** Chain snapshots in the lake, implied volatility, Greeks, spread strategies with bid ask fills, expiry handling.
5. **Portfolio.** Combine surviving strategies on their common period, correlation and drawdown overlap, allocation, and the funded account view of the whole portfolio.

Each stage ships as its own pull request with tests, so nothing reaches the desk unchecked.
