# Trading Labs

A research desk for systematic traders: store every strategy, run it through quant validation, and see how it would do in a prop firm evaluation. Research, develop, validate, deploy, as one continuous loop.

Markets covered by the registry: Indian options, Indian equity, US futures for prop accounts, US equity, crypto, and commodities for prop accounts.

## What is in it

| Area | Page | What it does |
| --- | --- | --- |
| Desk | Status, Live and paper | Counts by stage and market; forward results against the backtest with Sharpe retention |
| Research | Pipeline, Strategies | Idea to Live board; registry with the seven desk metrics and gate verdicts; research ledger per strategy |
| Backtest | Metrics lab | Seven desk metrics, PSR, deflated Sharpe from the real number of combinations, concentration and streaks |
| Backtest | Validation tools | PBO by CSCV, White's Reality Check with a stationary bootstrap, walk forward efficiency, cost stress |
| Backtest | Gates | Your own thresholds; missing evidence never counts as a pass |
| Prop firm | Funded lab | Monte Carlo of an evaluation you define: pass rate, failure reasons, cost per funded account, days to the next one |

Every formula is written down in [docs/METHODOLOGY.md](docs/METHODOLOGY.md) with its source.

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
python -m pytest -q                      # 34 tests
ENGINE_TOKEN=change-me uvicorn engine.api:app --port 8000

# 2. web
cd apps/web
cp .env.example .env                     # DATABASE_URL, AUTH_SECRET, ENGINE_TOKEN, one OAuth provider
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
- Input limits: trade dates 1970 to 2100 and spans up to 60 years, request bodies up to 25 MB, a work budget on PBO and the bootstrap, and at most two engine runs in flight per user.
- Containers run as non root users; secrets stay out of images through `.dockerignore`.

## Known limits

- Funded lab checks drawdown at the end of each day. Intraday trailing drawdown and consistency rules are not modelled.
- Funded lab resamples days from your history. It cannot know about regimes your history does not contain.
- The engine does not run backtests of strategy code yet; it analyses the trade lists and return matrices you bring from MultiCharts, MATLAB, Python or any other platform.

Research tooling only. Nothing here is investment advice.
