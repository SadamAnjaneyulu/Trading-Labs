# Dhan market recording

## Start from the desk

1. Confirm that your Dhan Data API plan and exchange permissions cover the instruments and private storage you intend to use. In [Dhan Web](https://web.dhan.co), open **Profile → Trading & Data APIs → Generate Access Token / API Key**. Generate an access token.
2. Sign in as a Trading Labs admin. Open **Data → Dhan recording** at `/app/dhan`. Enter your numeric Dhan client ID and access token here. Keep the token out of chat, source control and the agent. The desk never asks for a PIN or TOTP.
3. For options, select NIFTY, BANKNIFTY or a Dhan underlying ID. For the order book, enter a tradable security in Dhan's segment and security ID format, such as `NSE_EQ:1333`. Check the current ID in Dhan's instrument list. An index itself has no order book. Select **Off** for IV if you only need depth.
4. Select **Connect Dhan**. During a session, check **Last sample** and open **IV chart** or **Depth chart**. Select the stream in **Live feed**. Compare the time and prices with Dhan. A collector timestamp measures receipt time and can include old quotes.
5. After about two minutes, check **Last successful storage upload**. In **Research charts → Historical replay**, select the session date in IST, instrument and recording. Replay one batch or the displayed time window. **Download CSV** returns the selected batch. You can close all browsers while the recorder runs.

The desk makes read-only requests. A broker token can have broader powers, so protect it. The recorder stops at expiry, at most 24 hours from connection. Use **Reconnect Dhan** with a new token before the next session. **Disconnect** clears the encrypted credentials, stops new sampling and queues the last batch. Previous recordings remain. To revoke the token itself, use Dhan.

## Scope and interpretation

The server aims for one snapshot every 15 seconds on weekdays, 09:15–15:30 IST. Queue latency, API limits and retries can introduce gaps. There is no holiday calendar or automatic backfill. Check holidays and quote freshness before using a session. The chart polls the desk every five seconds.

- Depth captures up to five paired bid and ask levels for one security. CSV columns are UTC timestamp, bid price, bid quantity, ask price, ask quantity.
- IV captures calls and puts separately for one underlying, using the nearest two to four future expiries, excluding today, and up to 60 strikes per side. CSV columns are UTC timestamp, India calendar days to expiry, strike, annual IV in percent. Multiple expiry calls may return at slightly different times. The oldest observation sets the snapshot time.
- Research charts use these snapshots to study changes in displayed liquidity and volatility. They cannot establish hidden order size or reconstruct every trade. The recorder does not generate OHLCV bars, fill paper orders or send orders to Dhan.
- The archive picker can combine up to 30 minutes of IV or depth from the start of the session through the selected batch. Replay requires consistent depth counts and a bounded IV grid. Choose a single recording if the instrument changes. Only use archived data in accordance with your subscription.

## Operations

The Vercel web project requires Node 22+, Vercel Queues, `ADMIN_EMAILS`, `AUTH_SECRET`, Neon and the private storage settings in [DEPLOY.md](DEPLOY.md). Set `LAKE_ROOT`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` on the web project. The key needs read and write access under the lake prefix. An optional dedicated high-entropy `DHAN_ENCRYPTION_KEY` overrides the default server secret for credential encryption. Rotating the effective key requires reconnecting. Keep production credentials and the production database isolated from preview deployments.

The production build applies Prisma migrations. The queue trigger in `apps/web/vercel.json` delivers work to `/api/queues/dhan`. Queue messages contain opaque job identifiers and schedule times. No collection starts until an admin connects. Account-wide vendor limits apply across all clients. Stop external collectors for the same feed. Vercel invocations, Queues, Neon may incur charges.

Each sample updates the latest chart and a pending batch together in Neon. The worker seals a batch at eight observations, around two minutes, on a format change, or when recording stops. It uploads gzip CSV to `recordings/dhan/<owner>/<id>.csv.gz` under the lake prefix and verifies a read-back against SHA-256 before clearing the temporary CSV. Keep the Neon recording index alongside the bucket. It identifies each file's owner, instrument, clock, time range and digest. Replay verifies the digest again.

If delivery stalls, check the Dhan plan, account status, queue logs and storage permissions. Use **Resume recording** to retry pending uploads and reschedule a valid session. Collection pauses at 24 sealed pending batches. A failed or expired session needs a fresh token. Monitor **Last sample**, **Last successful storage upload** and **Samples pending upload** separately.

Run `DHAN_LOCAL_TEST=1 npm test` in `apps/web` with a migrated disposable PostgreSQL database on 127.0.0.1 for the integration fixture. It uses simulated Dhan and queue responses and a local HTTP bucket.
