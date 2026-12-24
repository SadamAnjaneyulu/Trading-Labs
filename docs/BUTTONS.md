# What every button does

A page by page guide to Trading Labs: each control, what it sends, what logic runs, what it writes and what you see
afterwards. The last column of each table is the result of the click through on a Vercel preview with a test
account on a copy of the database (20 December 2026).

Conventions used throughout:

- **Server action** means a function in `apps/web/src/app/actions.ts`. Every one checks that you are signed in and
  reads or writes only rows that belong to your account. A row id from another account is treated as not found.
- **Engine** means the Python service in `services/engine` (FastAPI). The web app calls it with a shared token, one
  call per user at a time (`withEngineSlot`), so one person cannot flood it.
- **Activity log** is in the account menu, top right. Every tool writes one line there with the time and
  the result. A dot on the account button means something new is in it; Clear empties it. It lives in the browser only.
- **Saved** means the small green tick message beside a button. It appears after a write succeeds and disappears as
  soon as you change a field again, so it never describes values you have since edited.
- Deletes never use a browser pop up. The button turns into a red confirm button and a Keep button in place.

Test results: **Passed** means clicked in a real browser and the outcome checked. **Unit tested** means covered by
the automated tests but not clicked. **Not clicked** says why.

---

## Landing page `/`

| Control | What it does | Result |
| --- | --- | --- |
| Method, Workspace (header) | Scroll to the checks section and the tools section of the same page. | Passed |
| Sign in, Start your lab (signed out) | Link to `/login`. | Passed |
| Open your lab (signed in) | Link to `/app`. Any `/app` page opened while signed out sends you to `/login`. | Passed |
| See what it checks | Scrolls to the three families of checks. | Passed |
| Funnel figure | Static example figures. Each line says how many ideas stopped at that stage, and the counts add up (48, 31, 14, 6, 3, 2, 1). It is labelled as example figures, not results. | Passed |

## Sign in `/login`

| Control | What it does | Result |
| --- | --- | --- |
| Continue with GitHub | Starts the Auth.js GitHub sign in. On return a database session is created and you land on `/app`. | Not clicked: it hands off to GitHub and the code is unchanged from production |
| Continue with Google | Shown only when Google keys are set on the server. Same flow as GitHub. | Not shown on the preview |
| Back to the home page | Link to `/`. | Passed |

## App shell (every page under `/app`)

| Control | What it does | Result |
| --- | --- | --- |
| Top bar | Desk, Markets, Research, Strategies, Portfolio, Data. The open section is underlined, and its pages are the tabs below. | Passed |
| Search box (Ctrl K) | Finds a page or an instrument by name and opens it. | Passed |
| Account menu | Settings, Gates, the activity log, the light or dark switch and Sign out. | Theme switch passed; the rest not run again since the redesign |
| Sign out | Server action `signOut` ends the database session and returns you to `/`. | Passed |
| Bottom bar (phones) | Desk, Markets, Research, Strategies and More. More lists every other page. | Passed at 390 px wide |

## Desk `/app`

| Control | What it does | Result |
| --- | --- | --- |
| Setup steps (empty account) | Three cards: set your gates, add a strategy, compute metrics from a trade list. Each links to the page that does it. | Passed |
| Stage counts and bars | Counts strategies per stage from the database. Read only. | Passed |
| Recently updated | The latest strategies by last change, each linking to its page. | Passed |

## Live `/app/live`

Read only. Lists strategies in the Paper or Live stage with forward results beside the backtest.

| Column | Logic | Result |
| --- | --- | --- |
| Retention | Forward Sharpe divided by backtest Sharpe, shown only when the backtest Sharpe is above zero. Green at 60% or more, amber 30% to 60%, red below 30%. | Passed (100% when forward equals backtest) |
| Since | The forward start date saved on the strategy, or Not set. | Passed |

## Pipeline `/app/pipeline`

| Control | What it does | Result |
| --- | --- | --- |
| New strategy | Link to `/app/strategies/new`. | Passed |
| Stage columns | One column per stage, Idea to Killed, with a count. Each card links to its strategy and shows Sharpe, PF, drawdown and the gate badge. Scrolls sideways on small screens. | Passed |

## Strategies `/app/strategies`

| Control | What it does | Result |
| --- | --- | --- |
| Market, Stage, Sort by, Search | Plain form fields. Nothing changes until you apply. | Passed |
| Apply filters | Submits the form as URL parameters (`?market=&stage=&sort=&q=`), so a filtered view can be bookmarked. The server filters your strategies by market and stage, searches name and instrument, and sorts. | Passed |
| Clear, Clear filters | Link back to `/app/strategies` with no parameters. Shown only when a filter is set. | Passed |
| Count | "X of Y strategies": rows shown out of all you have. | Passed |
| Strategy name | Opens the strategy page. | Passed |
| Gates badge | See Gates below for the rule. | Passed |

The note under the table is deliberate: sorting by a metric ranks the best looking backtests, which is not evidence.

## New strategy `/app/strategies/new` and a strategy page `/app/strategies/[id]`

| Control | What it does | Result |
| --- | --- | --- |
| Fields | Name (required), market, stage, instruments, execution timeframe, account, hypothesis, mechanism, exact rules, falsification, backtest metrics, validation evidence, forward results, notes. Long stored numbers are shown to four decimals; the full value is kept unless you edit that field. | Passed |
| Create strategy | Server action `saveStrategy` validates every field (zod), refuses more than 1,000 strategies per account, creates the row and opens its page, which shows "Strategy created". | Passed (empty name is stopped by the required check) |
| Backtest these rules, or Backtest this idea | Saves unsaved edits, then sends the strategy's rules, hypothesis and notes to the research agent. Off only while all three are empty, and says so. Shown to desk admins when a model key is set. | Passed on a local copy with a scripted model |
| Save changes | Same action with the id: updates only if the strategy is yours. The bar shows Unsaved changes while you edit and Changes saved after. | Passed (stage, metrics and validation edits persisted) |
| Cancel (new only) | Back to the list without saving. | Passed |
| Delete strategy | Asks "Delete this strategy and its ledger for good?" with Delete for good and Keep it. Delete for good runs `deleteStrategy`, which removes the strategy and its ledger, then returns to the list. | Passed |
| Gate badge (header) | Recomputed from the saved validation evidence every time the page loads. | Passed |

### Research ledger (on the strategy page)

| Control | What it does | Result |
| --- | --- | --- |
| Log experiment | Server action `addLedgerEntry`: change (required), reason, dataset, combinations tested, result and decision (Continue, Modify, Freeze, Promote, Kill). Also marks the strategy as updated. The header counts experiments and total combinations, which is the search size that selection bias depends on. | Passed |
| Remove, then Remove or Keep | Inline confirm. `deleteLedgerEntry` deletes only an entry on one of your strategies. | Passed (both Keep and Remove) |

## Final exam (step 6 on a run page) and Seen days `/app/seen`

| Control | What it does | Result |
| --- | --- | --- |
| See the exams that fit | Lists unseen stretches with their trading days and the odds of a pass, and the lengths of new days to wait for. Reads dates and bar counts only. | Passed on made-up prices |
| Mine is a different kind of rule | Shown when a rule on a related index may be the same kind and one of the two is code. Ticking it frees those days and is written on the result. | Tested in code |
| Choose this, then Yes, use these days | Runs the frozen rule once on those days, stores the result and marks the days as seen, then opens the result. | Passed on made-up prices |
| Choose this, then Yes, draw 50 stocks | Draws the stocks, stores them with the rule, and starts the exam on GitHub. The page asks GitHub once a minute and shows the link when the result is stored. | Passed on made-up prices, with a stand-in for GitHub |
| Run it again, same stocks | Shown when the GitHub run broke off before a result. | Passed on made-up prices, with a stand-in for GitHub |
| Freeze it | Fixes the rule today for the next 63 to 378 trading days. | Passed on made-up prices |
| Count the days so far, Sit the exam | Counts stored days since the freeze. The exam button appears when all are there. | Tested in code |
| Add a label | A note on a run, shown wherever the run is listed as having seen days. | Passed on made-up prices |

## Performance `/app/lab`

| Control | What it does | Result |
| --- | --- | --- |
| Trades, one per line | `date,pnl` per line, optional time, comma, semicolon or tab, a header line is skipped. P&L after costs at your size. | Passed |
| Starting capital, Calendar, Combinations searched, Sharpe spread across trials | Inputs to the metrics. Combinations searched (N) and the spread drive the deflated Sharpe. | Passed |
| Compute | Server action `computeMetrics` sends the list to engine `/metrics`. The engine parses each line, skips unusable ones and reports how many it skipped, builds daily P&L, then returns the seven desk metrics, the selection bias checks (probabilistic Sharpe, best Sharpe expected from noise for N trials, deflated Sharpe) and fragility (top 1, 5 and 10 trade shares, longest runs, average win and loss). | Passed. 90 trades with a header and one bad line: 2 lines skipped warning; win rate 60.0%, PF 1.55, return 4.37%, top 5 share 58.8%, checked independently in Python |
| Save to strategy, As | Choose the strategy and Backtest or Forward. Changing either clears the old Saved message. | Passed |
| Save to strategy (button) | `saveLabResult`. As Backtest: replaces the backtest metrics, stores the parsed trade list one row per trade, and replaces DSR and top 5 share in the validation evidence so gates never grade a new backtest on old numbers. As Forward: replaces the forward metrics and keeps the first forward date. | Passed (both) |

## Robustness `/app/validate`

| Control | What it does | Result |
| --- | --- | --- |
| Compute PBO | Engine `/validate/pbo`. Combinatorially symmetric cross validation: the rows are cut into the chosen even number of blocks; for every way to pick half of them as in sample, the best column in sample is ranked out of sample. PBO is the share of splits where that winner lands in the bottom half. Shows PBO, median out of sample rank, how often the winner loses out of sample, and splits and combinations. | Passed (32 rows by 4 columns of noise, 8 blocks: 70 splits, PBO 0.543, which is what noise should give) |
| Run Reality Check | Engine `/validate/reality-check`. White's Reality Check: each column is demeaned, whole rows are resampled in stationary bootstrap blocks, and the best Sharpe of each resample builds the null. Shows the p value, the best combination, its Sharpe, the null median and 95th percentile, and the percentile against noise. | Passed (p 0.748 on noise) |
| Walk forward Compute | Engine `/validate/walk-forward`. Each fold's returns are annualised linearly by its own days (return / days x 252). WFE is the mean annualised out of sample return divided by the mean annualised in sample return; undefined when the in sample mean is not positive. | Passed (0.18/504 and 0.22/504 in, 0.05/126 and 0.09/126 out: 10.0%, 14.0%, WFE 1.40, matching a hand calculation) |
| Run stress | Engine `/validate/cost-stress` on the trade list stored on the chosen strategy: the desk metrics are recomputed after charging each extra cost on every trade. | Passed (the +0 row matched Performance exactly; PF 1.55, 1.52, 1.48, 1.42 for 0, 2, 5, 10) |

These results are not saved automatically. Enter the numbers you accept on the strategy page under Validation
evidence, so you decide what counts.

## Gates `/app/gates`

| Control | What it does | Result |
| --- | --- | --- |
| Five thresholds | DSR at least, PBO at most, walk forward efficiency at least, null percentile at least, top 5 trades share at most. Empty means the gate is off. A value that is not a number gets a red border. | Passed |
| Save gates | Checks every field first and names any that is not a number. Then `saveGates` stores them on your account settings. The error clears as soon as you edit a field. | Passed |

How a badge is decided (`lib/gates.ts`): every gate you set must have a value that clears it. Missing evidence is
untested, never a pass. Cost stress, the locked out of sample result and cross market (when tested) count too: a
failed one fails, a contaminated out of sample fails. The badge reads Fails N, N untested, Not tested, or Passes set
gates.

## Prop sim `/app/funded`

| Control | What it does | Result |
| --- | --- | --- |
| Add a saved strategy | Lists strategies that have a stored trade list and adds one as a row. | Passed |
| Paste a trade list | Adds an empty row with a name, contracts and a text box for `date,pnl` lines. | Passed |
| Name, Contracts | Contracts multiplies the list's P&L. | Passed |
| Remove, Remove all | Removes one row or all rows. Remove all appears only when there are rows. | Passed |
| Your saved rule sets | Loads a saved set into the rule fields and shows Loaded. The chosen set stays selected. | Passed |
| Save rule set | Saves the current rules under the name you typed (`saveRuleSet`), replacing a set of the same name. | Passed |
| Delete rule set | Inline Delete for good or Keep it, then `deleteRuleSet`. | Passed |
| Rule fields | Account size, profit target, max drawdown and its type (trailing end of day, trailing intraday, static), trailing lock, daily loss limit and what it does, minimum and maximum days, fees, consistency rule, open loss check and the intrabar order assumption. Nothing is prefilled because firm rules change. | Passed |
| Also simulate payouts | Shows the funded account and payout rules. Empty account fields copy the evaluation's. | Passed |
| Run evaluation | Checks there is a list, then the rules, then sends everything to engine `/funded/simulate`. Each simulated evaluation draws days from your history with replacement (single days or blocks) until it hits the target after the minimum days, breaches a limit or runs out of days. Returns pass rate with its sampling range, failure reasons, cost per funded account and days to the next funded account; with payouts, chance of a payout, payouts per account, paid to you (mean, median, 90th percentile), breaches and net per funded account. Any edit clears an old error. | Passed (rules 50,000 / 3,000 / 2,000 trailing end of day / 1,000 daily / 5 days / fee 100: pass rate 79.6%, cost $126 = 1.26 evaluations x $100; payouts mean $1,514 minus $126 = net $1,389 shown) |

## Agent `/app/assistant`

| Control | What it does | Result |
| --- | --- | --- |
| Starter questions, message box, Send, Ctrl or Cmd + Enter | Sends your request to the model (gpt-oss-120b through Groq). The agent can read market data coverage, run the backtest grid on the engine and show every combination's metrics. | Not clicked: the preview has no model key. The page shows the setup note instead |
| New chat, the list of past chats, Search chats, Show older chats | Every question and answer is saved with its results and charts (`ChatSession`, `ChatMessage`). The list shows 8 chats at a time, newest first. Several chats can work at once: each shows Working, then New answer. The answer is saved even when the page is closed. The model gets only the chat that asked. The side panel on every page has the same list under Chats | Passed in a browser on a local copy with a stand in model: three ideas on one instrument at the same time, page closed while they ran, reopened, reloaded, searched, desktop and 390 px |
| Copy answer | Copies the answer text and shows Copied. | Not clicked, same reason |

## Data `/app/data`

| Control | What it does | Result |
| --- | --- | --- |
| Stored data | Engine `/lake/holdings`: one line per index (Nifty 50, Bank Nifty, Sensex), then Stocks and other markets. A line opens to Index, Futures and Options. Lists show 25 rows at a time and have a search box; options are listed by year of expiry, and Show strikes reads one expiry (`/lake/option-expiry`). Look at bars fills the bar viewer and scrolls to it. The list is kept for a minute; Refresh reads it again. While a download is running, some series say "not counted yet". | Passed in a browser on a local copy with 1,600 stocks, 219 futures and 953 expiries of made up bars; not run against the real bucket |
| Show bars | Engine `/lake/bars`: up to 2,000 bars between the dates, optionally resampled inside each session so no bar spans two sessions. The table shows the first 500 and says when there are more. With no matching bars it says so in words. | Passed for the empty result |
| Add to the lake (admins only) | Sends the CSV to engine `/lake/ingest` (or a direct upload to storage when configured), converts times from the CSV's time zone to UTC, assigns session dates with the evening cutover, and merges into yearly Parquet files; a bar sent again replaces the old one. | Reached the engine; it failed because the engine has no market data storage set, which is Anji's pending bucket setup. Now reported in words |
| Add instrument, Edit, Save instrument, Cancel edit | `saveInstrument` stores the contract details the lab uses to turn points into money and dates into sessions. Edit loads a row into the form. | Passed |
| Remove, then Remove or Keep | `deleteInstrument`, then the form says the symbol was removed. | Passed |

## Settings `/app/settings`

| Control | What it does | Result |
| --- | --- | --- |
| Download backup | `exportData` returns every strategy with its ledger, your gates and rule sets as one JSON file named `trading-labs-YYYY-MM-DD.json`. | Passed |
| Sign out | Ends the session and returns to the home page. | Passed (account menu, Sign out; the Settings button calls the same action) |

## Not found and errors

Unknown pages show a not found page with links home. A server error inside the app shows a short message with a
Try again button that re-renders the page.
