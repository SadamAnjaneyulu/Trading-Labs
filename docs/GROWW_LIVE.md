# Groww live recording

Collects a five-level order book and options implied volatility (IV) from your Groww trading API while your browser is closed. It only reads market data. The separate [Groww history download](GROWW_HISTORY.md) runs in GitHub and is not touched by this page.

## Start from the desk

1. On [Groww's API keys page](https://groww.in/trade-api/api-keys), approve the API key for today. Your trading API plan must be active.
2. Sign in as a Trading Labs admin and open **Data → Groww live** at `/app/groww`. Enter the API key and secret there, once. Keep them out of chat, source control and the agent.
3. For options, choose NIFTY, BANKNIFTY, SENSEX or another underlying such as `NSE:RELIANCE`. For the order book, enter the exchange and Groww's trading symbol, such as `NSE:RELIANCE` or `NSE:NIFTY26DECFUT`. An index has no order book. A future has to be replaced with the next contract when it expires.
4. Select **Connect Groww**. During a session, check **Last sample** and open **IV chart** or **Depth chart**.
5. After about two minutes, check **Last successful storage upload**. In **Research charts → Historical replay**, select the session date in IST, instrument and recording.

**Every trading day**: Groww ends all logins at 06:00 IST, so approve the key again before 09:15 IST. If the login is refused, the page says so and the recorder tries again every 10 minutes. After approving, **Resume recording** tries straight away. You do not enter the key again.

**Disconnect** removes the stored key and secret, stops sampling and queues the last batch. Previous recordings remain. To revoke the key itself, use Groww.

## Scope and interpretation

The server aims for one snapshot every 15 seconds on weekdays, 09:15–15:30 IST. Queue latency, API limits and retries can introduce gaps. There is no holiday calendar and no backfill: Groww has no order book history, so only what is recorded here can be replayed.

- Depth captures up to five paired bid and ask levels for one instrument. CSV columns are UTC timestamp, bid price, bid quantity, ask price, ask quantity.
- IV captures calls and puts separately for one underlying, using the nearest two to four expiries after today and up to 60 strikes per side. Groww reports zero for strikes that have not traded, and those are left out. CSV columns are UTC timestamp, India calendar days to expiry, strike, annual IV in percent.
- Groww gives no time for the book itself, so every snapshot carries the time the desk received it.
- These snapshots cannot establish hidden order size or reconstruct every trade.

## Limits

Groww allows 10 live requests a second and 300 a minute, and 150 logins a day, for the whole account. The recorder uses at most about 20 requests a minute and normally one login a day. The history download uses up to about 270 a minute, so do not add other programs while it runs.

## Operations

The Vercel web project requires Node 22+, Vercel Queues, `ADMIN_EMAILS`, `AUTH_SECRET`, Neon and the private storage settings in [DEPLOY.md](DEPLOY.md). An optional dedicated high-entropy `GROWW_ENCRYPTION_KEY` overrides the default server secret for encrypting the key, secret and session. Rotating the effective key requires reconnecting.

The production build applies Prisma migrations. The queue trigger in `apps/web/vercel.json` delivers work to `/api/queues/groww`. Each sample updates the latest chart and a pending batch together in Neon. The worker seals a batch at eight observations, around two minutes, on a format change, or when recording stops. It uploads gzip CSV to `recordings/groww/<owner>/<id>.csv.gz` under the lake prefix and verifies a read-back against SHA-256 before clearing the temporary CSV. Keep the Neon recording index alongside the bucket. Collection pauses at 24 sealed pending batches.

This page replaced the Dhan recorder. The old `DhanConnection` and `DhanRecording` tables and any `recordings/dhan/` files are left in place, unused.

Run `GROWW_LOCAL_TEST=1 npm test` in `apps/web` with a migrated disposable PostgreSQL database on 127.0.0.1 for the integration fixture. It uses simulated Groww and queue responses and a local HTTP bucket.
