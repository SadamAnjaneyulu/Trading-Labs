# Deploy for free, nothing on your laptop

Everything runs on free plans and is set up from a browser, so you can use Trading Labs from your phone or any computer. No credit card is needed for any of the services below.

## The stack

| Part | Service (free plan) | What you get free | What happens at the limit |
| --- | --- | --- | --- |
| Web app (Next.js) | Vercel Hobby | 1M function calls, 4 hours of active CPU, 360 GB-hours of memory a month (shared by both Vercel projects), 300 s per request | Vercel pauses the projects; no bill |
| Quant engine (FastAPI) | Vercel Hobby, second project | same pool as above, 2 GB memory, 1 vCPU | same |
| Database (strategies, trades, users) | Neon Free | 1 GB per project, 100 compute hours a month, sleeps after 5 idle minutes | compute pauses or writes stop; no bill |
| Market data lake (Parquet) | Backblaze B2 | 10 GB stored, free reads up to 3 times what is stored | uploads stop past 10 GB without a card |
| Backups and setup jobs | GitHub Actions (private repo) | 2,000 Linux minutes a month | jobs stop |
| Sign in | GitHub OAuth | free | |
| AI assistant | Groq free plan, Cloudflare Workers AI free plan as backup | Groq: 100 requests a day, 10 a minute, 8K tokens a minute. Cloudflare: 10,000 neurons a day, about 150 short questions | requests are refused until the next day; no bill |

Checked against each provider's pricing page on 20 December 2026. Free plans change, so look again before you rely on a number.

Cloudflare R2 works too (10 GB free, no fees for downloads), but turning R2 on asks for a payment card. The code supports both; only the settings differ.

Vercel's Hobby plan is for personal, non commercial use. When you start charging other people for Trading Labs, move the two Vercel projects to the Pro plan ($20 a month).

Put the three services in the same area so server to server calls stay fast: Vercel `iad1` (set in `vercel.json`), Neon `AWS US East 1`, and B2 `US East`. Pages still load from Vercel's network close to you.

## What runs where

```
phone / laptop browser
   │  pages, sign in
   ▼
Vercel: web (apps/web) ──── Neon Postgres (strategies, trades, users, locks)
   │  bearer token          
   ▼                        
Vercel: engine (services/engine) ── Backblaze B2 bucket: lake/ (Parquet bars)
   ▲                                   ▲
   └──── browser uploads CSV files straight to the bucket's inbox/ with a 10 minute signed link
GitHub Actions: weekly encrypted database backup into a second bucket
```

Request bodies on Vercel are capped at 4.5 MB, so market data files never pass through the web app: the browser uploads them straight to the bucket, and the engine merges them into the lake. Trade lists pasted into the Performance must stay under about 4 MB (roughly 80,000 trades).

## Setup, in order

Use a password manager to make and keep the secrets below. Every secret marked "random" should be at least 40 random letters and digits.

### 1. Database: Neon

1. Sign up at neon.com with GitHub. Create a project named `trading-labs`, Postgres 17, region AWS US East 1 (N. Virginia).
2. On the project dashboard, open **Connect**. Copy two connection strings:
   - with **Connection pooling** on: this is `DATABASE_URL`
   - with it off: this is `DIRECT_URL`

### 2. Market data storage: Backblaze B2

1. Sign up at backblaze.com, choose B2 Cloud Storage and region US East. No card is needed.
2. **Buckets > Create a Bucket**: name it, for example, `yourname-tl-lake`, Private, default encryption on. Make a second private bucket for backups, for example `yourname-tl-backups`.
3. On each bucket, **Lifecycle Settings**: choose "Keep only the last version of the file". B2 keeps old versions otherwise, and they count against the 10 GB.
4. On the lake bucket also add a custom lifecycle rule for the prefix `inbox/`: hide after 1 day, delete 1 day after hiding. That clears any upload that was never merged.
5. **Application Keys > Add a New Application Key**: one key with read and write access to the lake bucket only, and a second one for the backups bucket only. Copy each `keyID` and `applicationKey` when shown; B2 shows the key once.
6. The bucket list shows the endpoint, for example `s3.us-east-005.backblazeb2.com`. Your settings are:
   - `S3_ENDPOINT` = `https://s3.us-east-005.backblazeb2.com`
   - `S3_REGION` = `us-east-005` (the part after `s3.`)
   - `LAKE_ROOT` = `s3://yourname-tl-lake/lake`

### 3. Engine: Vercel project 1

1. Sign up at vercel.com with GitHub and allow it to read the `trading-labs` repository.
2. **Add New > Project**, import `trading-labs`, set **Root Directory** to `services/engine`. Vercel detects FastAPI.
3. Environment variables:
   - `ENGINE_TOKEN`: random
   - `LAKE_ROOT`, `S3_ENDPOINT`, `S3_REGION` from step 2
   - `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`: the lake bucket key
4. Deploy. Open `https://<engine>.vercel.app/health`: it shows `{"ok":true}`. Every other path answers 401 without the token, and 503 if `ENGINE_TOKEN` is missing.

### 4. Web app: Vercel project 2

1. **Add New > Project**, import the same repository, **Root Directory** `apps/web`.
2. Environment variables:
   - `DATABASE_URL`, `DIRECT_URL` from step 1
   - `AUTH_SECRET`: random
   - `ENGINE_URL`: `https://<engine>.vercel.app`
   - `ENGINE_TOKEN`: the same value as the engine's
   - `ADMIN_EMAILS`: your GitHub email (admins can upload market data)
   - `LAKE_ROOT`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`: same as the engine's
   - `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`: fill in after step 5, then redeploy
3. Deploy. Production builds run the database migrations first (`npm run vercel-build`); preview builds never touch the database.

### 5. Sign in: GitHub OAuth app

1. GitHub **Settings > Developer settings > OAuth Apps > New OAuth App**.
2. Homepage URL `https://<web>.vercel.app`, callback URL `https://<web>.vercel.app/api/auth/callback/github`.
3. Copy the Client ID and a new client secret into the web project's `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`, then **Redeploy**.

### 6. Repository secrets and the two jobs

In the GitHub repository, **Settings > Secrets and variables > Actions**, add:

| Secret | Value |
| --- | --- |
| `S3_ENDPOINT`, `S3_REGION` | from step 2 |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the backups bucket key |
| `BACKUP_BUCKET` | `yourname-tl-backups` |
| `BACKUP_PASSPHRASE` | random; keep it, it is the only way to read a backup |
| `DIRECT_URL` | from step 1 |
| `LAKE_BUCKET` | `yourname-tl-lake` |
| `LAKE_S3_ACCESS_KEY_ID`, `LAKE_S3_SECRET_ACCESS_KEY` | the lake bucket key (used only by Bucket setup) |

Then run the two jobs:

1. **Actions > Bucket setup > Run workflow**, origin `https://<web>.vercel.app`. This lets your browser upload files to the lake bucket.
2. **Actions > Database backup > Run workflow** once to check it. After that it runs every Sunday and keeps the newest 8.

To restore a backup: download it from the backups bucket, then `gpg -d file.sql.gz.gpg | gunzip | psql "$DIRECT_URL"` on any machine with gpg and psql.

### 7. Check it

1. Open `https://<web>.vercel.app` on your phone and sign in with GitHub.
2. **Market data**: pick a CSV, fill market, symbol, timeframe and time zone, **Add to the lake**. The coverage table shows the bars and how much of the 10 GB is used.
3. **Performance**: paste a trade list and save it to a strategy.

### 8. Research agent

The in-desk agent is available to `ADMIN_EMAILS`. It answers questions about financial markets, quantitative research and Trading Labs. Obvious unrelated requests are declined before any model call. Brief confirmations can follow a market question. If the desk asks for context, include the instrument or research task in the request.

The desk uses GPT-OSS 120B and tries configured providers in order. Limits and costs depend on the account and plan attached to each key.

1. Keep or add `GROQ_API_KEY` in the Vercel **trading-labs** web project. The model's free tier is published on [Groq's rate-limit page](https://console.groq.com/docs/rate-limits).
2. Create a key from the [NVIDIA GPT-OSS 120B model page](https://build.nvidia.com/openai/gpt-oss-120b) using **Get API Key**. Add the key as a sensitive `NVIDIA_API_KEY` in the web project's Production environment. NVIDIA documents the [chat and tool-call API](https://docs.api.nvidia.com/nim/reference/openai-gpt-oss-120b-infer). If Groq reaches quota or fails, the desk tries NVIDIA.
3. For an optional Cloudflare Workers AI fallback, add `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with Workers AI access.
4. Redeploy the web project after changing environment variables. Open **Research → Agent** and test a market question. **Research demo → Ask the agent** exercises a backtest tool call. **Run backtest** in the demo runs the same test even if model providers are unavailable.

AI written code runs in Vercel Sandbox, which the Hobby plan includes free (5 active CPU hours and 5,000 sandboxes a month, then it pauses until the next month, no bill). The first code run builds a base sandbox named `tl-python-base` with numpy and pandas, which takes about 15 seconds; later runs fork it. The web project authenticates to Sandbox with its Vercel OIDC token, so no key is needed.

A single chat request can involve several model calls when the agent uses research tools. Simple explanations can skip tool calls. The desk keeps successful tool results visible if the provider stops before summarizing them.

## Limits to keep in mind

- **4 hours of active CPU a month** is the tightest limit. Page views use milliseconds; the engine's work budget caps the largest Funded lab run at about 40 seconds, so a month holds a few hundred of the largest runs and far more ordinary ones. Vercel's usage page shows where you are.
- **One request runs at most 300 s.** The engine refuses work it cannot finish in time (the Funded lab work budget, the PBO budget).
- **Uploads up to 100 MB per file.** Split larger files by year.
- **Neon: 1 GB.** A trade row takes about 200 bytes with its index, so about 5 million trades.
- **B2: 10 GB.** One year of 1 minute bars for one futures contract is about 5 to 8 MB.
- **Cold starts**: the first request after a quiet spell takes a few seconds while Neon and the engine wake up.
- **Market data ingests are serialised by the web app.** Do not write to the bucket lake from the command line while someone uploads from the web.

## Dhan cloud recording

See [Dhan setup and operations](DHAN_CLOUD.md) for the admin connection, Vercel queue, private B2 archive and session replay.
