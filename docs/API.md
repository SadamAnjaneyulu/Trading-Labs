# Research API and MCP server

Trading Labs exposes its research tools to any AI or program. The same tools power the research agent in the app, the REST API and the MCP server, so a test run from Claude Code gives the same numbers, the same checks and the same research ledger entry as one typed into the side panel.

| Way in | Address | Use it from |
| --- | --- | --- |
| MCP server | `https://<your web app>/api/mcp` | Claude Code, Codex, Gemini CLI, Cursor, any MCP client |
| REST API | `https://<your web app>/api/v1` | Scripts, notebooks, any language |
| Side panel | The Ask the agent button on every app page | Your browser, phone included |

Production today: `https://trading-labs-orpin.vercel.app`.

## 1. Make a key

Settings, API and MCP access, Make a key. The key starts with `tl_` and is shown once; only its SHA-256 fingerprint is stored. A key acts as you, works only while your email is in `ADMIN_EMAILS`, and can be revoked on the same page. Keep it out of chats, screenshots and repositories. Put it in your shell profile or your AI tool's own config, never in this repository.

The Settings page shows the commands below with your address and key filled in.

## 2. Connect

**Claude app (web, desktop, phone)**

Connectors, Add custom connector. URL `https://trading-labs-orpin.vercel.app/api/mcp`, sign in with **API key**, sent as **Authorization: Bearer**.

**Claude Code**

```bash
claude mcp add --transport http trading-labs https://trading-labs-orpin.vercel.app/api/mcp \
  --header "Authorization: Bearer tl_your_key"
claude mcp list        # trading-labs ... Connected
```

Add `--scope user` to have it in every project. Then ask in plain words, for example: "Using trading-labs, is there a 5 minute time of day bias on MNQ? In sample to the end of 2023."

**Codex** (`~/.codex/config.toml`)

```toml
[mcp_servers.trading-labs]
url = "https://trading-labs-orpin.vercel.app/api/mcp"
bearer_token_env_var = "TRADING_LABS_KEY"
```

and `export TRADING_LABS_KEY=tl_your_key` in your shell profile.

**Gemini CLI** (`~/.gemini/settings.json`)

```json
{
  "mcpServers": {
    "trading-labs": {
      "httpUrl": "https://trading-labs-orpin.vercel.app/api/mcp",
      "headers": { "Authorization": "Bearer tl_your_key" },
      "timeout": 300000
    }
  }
}
```

**Any other MCP client**: Streamable HTTP transport, URL above, header `Authorization: Bearer tl_your_key`. The server is stateless: every POST is answered with one JSON response and no session is kept. Raise the client's tool timeout to 300 seconds, since a large validation can take a minute or more.

## 3. Tools

Call `tools/list` (MCP) or `GET /api/v1` (REST) for the full input schema of each tool.

| Tool | Stage | What it does |
| --- | --- | --- |
| `list_market_data` | Any | Series in the data lake with bar counts and date ranges. `search` finds names; a long list is grouped |
| `test_idea` | All stages | One idea, start to finish: finds the data, holds back the newest 30% of days, fills in costs and capital, counts every earlier try on the instrument, then runs tests 1 to 5 in order and stops at the first fail. The final exam on the held back days is started by the user on the run page, never over the API or MCP. Takes a template with one value per parameter, or Python code. See [METHODOLOGY.md](METHODOLOGY.md) |
| `list_instruments` | Any | Point value, lot size, tick size, time zone and session cutover per instrument |
| `list_templates` | Any | The backtest templates and their parameters |
| `run_backtest` | Discovery | A template over a parameter grid (up to 500 combinations), seven desk metrics for every combination |
| `validate_strategy` | Validation | The grid split at `is_end` (on a locked series `end` must be before the lock): in sample and out of sample metrics per combination, deflated Sharpe, PBO, optional walk forward, cost stress, Monte Carlo and regimes, and the out of sample contamination count |
| `time_of_day_profile` | Discovery | Mean return per time slot (for example every 5 minutes) or per weekday, with t stats, Benjamini Hochberg q values and an out of sample sign check |
| `study_condition` | Discovery | What price did after a condition you describe, against what normally follows at the same time into the session. No entry or exit. `code` defines `condition(bars)`, tested for look ahead. In sample days only; every horizon counts as a try |
| `check_strategy_code` | Before any code run | Static checks, a smoke run and a look ahead truncation test on the exact code. `run_python_strategy` refuses code without a passed check, and takes the check's run id as `check_id` in place of the code. Give `params` to test the first and last combinations of a grid too. On a locked series `end` must be before the lock |
| `run_python_strategy` | Discovery or validation | AI written `strategy(bars, ex)` run in an isolated sandbox, then scored and split at `is_end`. Code that declares `PARAMS` runs over a `params` grid (up to 200 combinations): seven metrics per combination, or with `is_end` the full validation (deflated Sharpe, PBO, walk forward, cost stress, Monte Carlo, regimes) |
| `score_trades` | Any | Desk metrics for a trade list from any platform, split at `is_end`, with cost stress and Monte Carlo |
| `list_research_runs` | Ledger | Newest research ledger entries with their ids |
| `get_research_run` | Ledger | One entry, with its result rows paged by `offset` and `limit` |
| `set_oos_lock` | Any | Locks a series' out of sample window from a date the user gives: every run, validation included, must end before it; only the final exam opens the locked days, and only the user can start it. A later date can only be set by the user |
| `submit_job` | Any | Queues a call of a heavy tool and returns a job id at once; the job waits for a free engine slot instead of being refused |
| `get_job`, `cancel_job` | Any | Read a job's status and, when done, its full answer; cancel one that has not started |
| `rerun_research_run` | Ledger | Runs an entry again from its stored request and says whether the data, the builds and the result are the same |
| `save_strategy_code`, `read_strategy_code` | Any | Store AI written code under a name as numbered versions (each with a static check), and read a version back with the version list. `check_strategy_code` and `run_python_strategy` take `code_name` in place of the code, and the ledger keeps the exact code that ran |
| `edit_strategy_code` | Any | Replaces one exact passage of the newest version and saves the result as the next version; the passage must appear exactly once |
| `get_run_trades` | Ledger | One combination of a template backtest or validation, run again: the seven metrics, then the deeper statistics (Sortino, skew and excess kurtosis of days and trades, Kelly, beta and correlation to the instrument), then its trades paged, with win and loss streaks, minutes held, MAE and MFE, exit reasons and results by year. A validation lists only in sample trades, so it is never another look at the out of sample period |
| `series_stats` | Discovery | Random walk and mean reversion tests on a market's log prices: Hurst exponent, Lo and MacKinlay variance ratios with robust z, half life with its Dickey Fuller t. Respects the out of sample lock. Also the normal day: range, move, up days, opening gaps and gap fills |
| `compare_series` | Discovery | Correlation, beta, yearly and daily correlation, and lead or lag between two instruments on the bars they share. P values adjusted for the lags checked; each lag counts as a try. Reads only days before either one's out of sample lock, or the older 70% when neither is locked |
| `get_example_code` | Any | Worked strategy code that follows the code contract and passes the code check (opening range breakout, intraday z score reversion, gap fade, session drift): templates to copy, not tested edges |
| `estimate_run` | Any | Combinations, bars in the window, whether a run fits the limits, and the expected time from your earlier runs of that kind. Runs nothing |

Every ledger entry also records who ran it (the in app agent, or the API key's name for REST and MCP) and how long it took, and AI written runs keep the code's printed output (first 2,000 characters) as a log. `list_research_runs` shows who ran each entry.

Every ledger entry carries a fingerprint: the web and engine git commits, a SHA-256 of the exact bars read (with row count and first and last bar), a SHA-256 of the code for AI written runs, and hashes of the request and the result. `rerun_research_run` compares the result hash, so it proves a run reproduces without printing any out of sample number.

Every choice that changes a result is a required input with no default: execution settings (point value, contracts, round trip cost, slippage, intrabar rule, capital), the in sample end date, walk forward folds, mode and selection rule, cost levels, Monte Carlo runs, regime lookback, time zone, bucket size, return definition and false discovery rate. The server sends the research rules as MCP instructions, so a connected AI is told to ask you rather than fill one in.

Long tables are paged, never cut and never ranked: a tool's text answer lists the first rows in grid order and tells the AI to call `get_research_run` with the run id and the next offset.

### Rules file for your AI

Settings has a rules file to save as `CLAUDE.md` or `AGENTS.md` in the folder your AI works in. It is built from the same rules the MCP server sends, with your app's address filled in and no key.

### Prompts

MCP clients that show prompts as commands get three: `test_trading_idea`, `time_of_day_study` and `audit_research_run`.

## 4. REST

```bash
KEY=tl_your_key
BASE=https://trading-labs-orpin.vercel.app

curl $BASE/api/v1 -H "Authorization: Bearer $KEY"

curl -X POST $BASE/api/v1/tools/time_of_day_profile \
  -H "Authorization: Bearer $KEY" -H "content-type: application/json" \
  -d '{"market":"cme","symbol":"MNQ","timeframe":"5m","tz":"America/Chicago","group":"time_of_day",
       "bucket_minutes":5,"return_kind":"bar","is_end":"2023-12-29","fdr_alpha":0.05}'
```

Success is `{ "ok": true, "summary": "...", "data": {...}, "run_id": "...", "request_id": "req_..." }`. Failure is `{ "ok": false, "error": "...", "code": "...", "request_id": "req_..." }`: `error` is for people, `code` is stable for programs.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | The body is not JSON |
| 401 | `unauthorized` | No key, or a revoked one |
| 403 | `forbidden` | The key's owner is not a desk admin |
| 404 | `not_found` | Unknown tool |
| 413 | `too_large` | Request too large |
| 422 | `invalid_input` | Invalid input, or a rule the engine refuses |
| 429 | `busy` | Two runs already in flight for you, after waiting up to 90 seconds. Wait the `Retry-After` seconds |
| 502 | `engine_error` | The engine failed |

The request id is also the `x-request-id` header, and each tool call writes one server log line with it (no arguments, no results). The paper and market routes use the same error shape.

**OpenAPI:** `GET /api/v1/openapi.json` describes every tool (OpenAPI 3.1, no key needed) for Postman, Insomnia or code generators.

## 5. Limits on the free plan

- One call may run for up to 300 seconds (Vercel Hobby). A 500 combination validation with walk forward, two cost levels and Monte Carlo on 40,000 bars took about 10 seconds on a test machine.
- Two engine runs at a time per user. Calls through `submit_job` queue instead of being refused, and run one at a time per user.
- `run_python_strategy` needs Vercel Sandbox, which only runs on Vercel and has a free monthly allowance.
- The in app agent runs on free models (Groq first, then Gemini, then Cloudflare), which cap the size of a request, so it loads tool groups as it needs them. Claude Code, Codex or Gemini use your own subscription, see every tool at once and reason better.
