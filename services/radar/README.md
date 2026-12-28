# News radar

A Cloudflare Worker (free plan) that reads news every minute, tags it on the map in
`apps/web/src/lib/news/graph.ts`, and stores headline, link, time and tags in D1 for 30 days.

- Sources: GDELT's article list; the Fed, ECB, White House, RBI, EIA, BEA, PIB and SEBI feeds; US results filings (SEC);
  MarketWatch and FXStreet headlines.
- Marked private, because their terms allow personal use only (the owner chose on 27 December to show them anyway): Economic Times, Mint,
  CNBC-TV18, Investing.com India and NSE results filings.
- Not read: Moneycontrol, Business Standard and CoinDesk ban automated reading; Financial Express has no working feed; Zee Business refuses it.
- Refused so far: EIA, SEC (it wants a contact address in the request) and FXStreet (rate limit).
- A small model (Llama 3.1 8B) says up, down or unclear, capped at 2,000 neurons a day. Its calls are not tested.
- `GET /news` has no password, so anyone with the address can read it. It is what the News tab reads; `GET /status` shows counts, failures and neurons used.
- The site uses it only when `RADAR_URL` is set; otherwise, or if it fails, it reads the sources itself.

Deploy: bundle `src/worker.ts` to one module (`npx rolldown src/worker.ts -f esm -o dist/worker.js`), create a D1
database with `schema.sql`, bind it as `DB` and Workers AI as `AI`, and add a `* * * * *` cron trigger.
