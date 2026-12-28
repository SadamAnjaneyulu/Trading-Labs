# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Trading Labs is a research desk for systematic traders: develop a strategy, validate it, see how it would do in a prop firm evaluation, then run it. See `README.md` for the page-by-page map and `docs/` for one document per feature.

## Commands

CI (`.github/workflows/ci.yml`) runs five test jobs on every pull request: web, engine, connector, harness2 and paper quotes. Node 22, Python 3.12.

```bash
# web (apps/web)
npm ci
cp .env.example .env            # DATABASE_URL, AUTH_SECRET, ENGINE_TOKEN, ADMIN_EMAILS, one OAuth provider
npx prisma migrate deploy       # needs Postgres 16
npm run dev                     # http://localhost:3000
npm run lint                    # type check only (tsc --noEmit)
npm test
npx vitest run src/lib/__tests__/deployLimit.test.ts     # one file; add -t "name" for one test
npm run build

# engine (services/engine)
pip install -r requirements-dev.txt
python -m pytest -q
python -m pytest -q tests/test_backtest.py -k <name>     # one test
ENGINE_TOKEN=change-me LAKE_ROOT=./lake uvicorn engine.api:app --port 8000

# connector (services/connector)
pip install -r ../engine/requirements-dev.txt
python -m pytest tests -q

# paper quotes (services/quotes)
npm ci && npm test              # one file: node --test adapters.test.mjs

# harness2 (repo root)
python -m pytest services/harness2/tests -q
```

`docker compose up --build` starts the whole stack (variables in `README.md`).

## Architecture

- **Web and engine are separate services.** `apps/web` (Next.js App Router, Auth.js, Prisma) calls `services/engine` (FastAPI, numpy) over HTTP through `src/lib/engine.ts`, with a shared `ENGINE_TOKEN` and a 280 s timeout. `services/engine/main.py` is only the Vercel entry point; the app is `engine/api.py`.
- **Statistics live in the engine**, so each formula exists once. A formula change also updates `docs/METHODOLOGY.md`, which records every formula and its source.
- **Two stores** (`docs/DATA_ARCHITECTURE.md`). Postgres holds what a person edits or what needs per-user scoping. Time series go to a Parquet lake read with DuckDB (`engine/store.py`; `LAKE_ROOT` is a folder or an `s3://` bucket). Bar `ts` is the bar's open time in UTC; `session_date` is in exchange time.
- **Multi-user.** Research tables carry `userId`; every read in `src/lib/data.ts` and every server action must be scoped to the signed-in user.
- **The desk agent** (`src/lib/agent/`, `docs/AGENT.md`) works in five stages: route, spec, act, verify, report. The model never sees a result; the reply is written from the tool output by code. It runs on free models with small token limits, so tools are grouped into skills that load on demand. Skill text is edited in `apps/web/agent-skills/*/SKILL.md`, then `npm run skills` regenerates `skillBodies.ts` (a test fails if they differ). The same research tools are served over REST and MCP (`docs/API.md`).
- **Live running reuses the backtest.** `engine/live.py` holds no rules of its own, and `tests/test_live.py` requires bar-by-bar replay to give the backtest's exact trades.
- **Orders.** Broker connections in the web app are read only. The website never sends an order. `services/connector` runs on the user's own Windows computer and does place them (`docs/CONNECTOR.md`); keep its guards (`armed`, simulator-only and demo-only platforms).
- **Long jobs** run outside the web app, as GitHub Actions workflows or in `services/kaggle_jobs`.

## Deployment traps

- Web and engine are two Vercel Hobby projects. A deployment allows 12 server functions, and the web app is at the limit. A new `maxDuration` or region value adds one: the build passes and the deploy fails. `deployLimit.test.ts` checks `maxDuration` only.
- The production web build runs `prisma migrate deploy`, so merging a migration changes the production database.
- The repository is public, so Actions logs and artifacts are too. Never print market data rows or keys in a job.

## Research integrity

The product exists to stop a lucky backtest passing as an edge (`docs/PLAYBOOK.md`). Do not weaken these:

- Days under an out-of-sample lock open only in a final exam, which only the user starts.
- Every run counts as a try. A second look at an out-of-sample window is reported as `CONTAMINATED OOS`.
- Missing evidence never passes a gate.
- A backtest result shows the full set of metrics and checks, not Sharpe alone. Checks run in order and pause at a failure for the user to decide.

## Owner's working rules

- Do not guess a strategy rule, parameter, instrument, cost or pass criterion. Ask. Do not add or remove filters or metrics silently.
- Before fixing something, find the root cause and check what else the change affects.
- No demo or made-up data in the site.
- Get the owner's approval of a plan before adding any new way to place real orders.
- No paid services for data storage or research jobs, and none that need a payment card. Warn before using up a limited free quota.
- The Groww download runs on GitHub Actions and the daily edge search on Kaggle. Ask where to run any other long job.
