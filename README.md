# Trading Labs

A research desk for systematic traders: store every strategy, run it through quant validation, and see how it would do in a prop firm evaluation. Research, develop, validate, deploy, as one continuous loop.

Markets covered by the registry: Indian options, Indian equity, US futures for prop accounts, US equity, crypto, and commodities for prop accounts.

## What is in it

| Area | Page | What it does |
| --- | --- | --- |
| Desk | Status, Live and paper | Counts by stage and market; forward results against the backtest with Sharpe retention |
| Trade | [Brokers](docs/BROKERS.md) | Each user connects Zerodha, Upstox, Dhan, Groww or ICICI Direct and sees holdings, positions and funds; read only |
| Trade | [Paper trading](docs/PAPER_RESEARCH.md) | Simulated fills, daily stops and quote adapters for Groww, Zerodha, ICICI Direct and ProjectX |
| Research | [Markets](docs/LIVE_MARKET.md) | Live option chains for India (ICICI Breeze) and crypto (Deribit): five level book imbalance, IV smile and surface, Greeks, Heston, GARCH and HAR |
| Research | [Data charts](docs/PAPER_RESEARCH.md) | Strategy diagnostics, factor tests, market regimes, IV surfaces, visible depth and prop rule comparisons |
| Research | Pipeline, Strategies | Idea to Live board; registry with the seven desk metrics and gate verdicts; research ledger per strategy |
| Research | Agent | Plain word ideas turned into tests: backtest grids, in and out of sample validation, time of day studies, sandboxed Python. Docked beside every page |
| Research | [Time windows](docs/TIME_WINDOWS.md) | Buy or sell every time window of the day, by weekday, after costs; fixed code, no AI model |
| API | REST and MCP | The same research tools for Claude Code, Codex, Gemini or any program: [docs/API.md](docs/API.md) |
| Backtest | Import trades | Seven desk metrics, PSR, deflated Sharpe from the real number of combinations, concentration and streaks |
| Backtest | Validation tools | PBO by CSCV, White's Reality Check with a stationary bootstrap, walk forward efficiency, cost stress |
| Backtest | Gates | Your own thresholds; missing evidence never counts as a pass |
| Prop firm | [Prop desk](docs/PROP_DESK.md) | Forward trade imports, historical replay, drawdown alerts, portfolio sizing and payout milestones |
| Prop firm | Funded lab | Monte Carlo of an evaluation you define (end of day, intraday or static drawdown, daily loss limit, consistency) and of the funded account after it: pass rate, failure reasons, cost per funded account, payouts and net per funded account |
| Data | Market data | Parquet market data lake: coverage, bar viewer with resampling, CSV ingest, contract specs |
| Data | [Crypto](docs/COINBASE.md) | Coinbase spot history read on demand for backtests, never stored; live level 2 order book in the browser |

To run it in the cloud for free from any device, follow [docs/DEPLOY.md](docs/DEPLOY.md).

How to use the desk, which tool answers which question and how each bias is handled: [docs/PLAYBOOK.md](docs/PLAYBOOK.md).

Every formula is written down in [docs/METHODOLOGY.md](docs/METHODOLOGY.md) with its source. Where each kind of data is stored, with its column types, is in [docs/DATA_ARCHITECTURE.md](docs/DATA_ARCHITECTURE.md).

## Layout

```
apps/web          Next.js 16 app (App Router, server actions), Auth.js, Prisma, Postgres, Tailwind 4
services/engine   Python quant engine (FastAPI, numpy): all metrics, statistics and simulations
docs              Methodology and the independent formula audit
```

The web app never computes a statistic itself. All numbers come from the engine, which has its own test suite, so the formulas live in one place.

## Run it locally

Requirements: Node 22, Python 3.12+, Postgres 16 (or Docker).

```bash
# 1. engine
cd services/engine
pip install -r requirements-dev.txt
python -m pytest -q
ENGINE_TOKEN=change-me LAKE_ROOT=./lake uvicorn engine.api:app --port 8000

# 2. web
cd apps/web
cp .env.example .env                     # DATABASE_URL, AUTH_SECRET, ENGINE_TOKEN, ADMIN_EMAILS, one OAuth provider
npm install
npx prisma migrate deploy
npm run dev                              # http://localhost:3000
```

Or everything at once:

```bash
POSTGRES_PASSWORD=$(openssl rand -hex 16) ENGINE_TOKEN=$(openssl rand -hex 32) \
AUTH_SECRET=$(openssl rand -base64 32) AUTH_GITHUB_ID=... AUTH_GITHUB_SECRET=... docker compose up --build
```

For GitHub sign in, create an OAuth app with callback URL `http://localhost:3000/api/auth/callback/github`.

## Multi user by design

Every table that holds research has a `userId`, and every read and write in `src/lib/data.ts` and `src/app/actions.ts` is scoped by the signed in user. That is the base for running this as a service later; billing and teams are not built yet.

## Security

- Every server action checks the session and scopes reads and writes to the signed in user; tested by trying to read, edit and delete another user's strategy.
- The engine is internal: not published in docker compose, no public API docs, and every call needs the shared `ENGINE_TOKEN`.
- On a public host the engine refuses every request when `ENGINE_TOKEN` is not set, instead of running open.
- Input limits: trade dates 1970 to 2100 and spans up to 60 years, request bodies up to 25 MB, a work budget on PBO and the bootstrap, and at most two engine runs in flight per user.
- Containers run as non root users; secrets stay out of images through `.dockerignore`.

## Known limits

- Intraday drawdown replays trades one at a time; open losses of trades held at the same time are not added together, because a trade list does not say which trades overlapped.
- Market data uploads from the web are limited to 100 MB a file (20 MB with a local lake) and to emails in ADMIN_EMAILS.
- On Vercel's free plan a request body is capped at 4.5 MB, so a pasted trade list must stay under about 80,000 trades; market data files go straight to the bucket and are not affected.
- Funded lab resamples days from your history. It cannot know about regimes your history does not contain.
- The engine runs four strategy templates itself; other ideas run as AI written Python in a Vercel Sandbox, or come in as trade lists and return matrices from MultiCharts, MATLAB, Python or any other platform.

Research tooling only. Nothing here is investment advice.
