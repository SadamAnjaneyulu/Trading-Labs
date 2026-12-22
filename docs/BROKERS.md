# Brokers

`/app/brokers` lets any signed in user connect their own broker and see holdings, positions and funds. It only
reads. There is no code that places, changes or cancels an order.

| Broker | What the user gives | Login ends (IST) | Notes |
| --- | --- | --- | --- |
| Zerodha (Kite Connect) | API key and secret, then logs in on Zerodha | 6:00 AM | The free Personal plan covers holdings, positions and funds |
| Upstox | API key and secret, then logs in on Upstox | 3:30 AM | |
| Dhan | An access token from Dhan Web | Up to 24 hours | Current prices need Dhan's Data API plan |
| Groww | API key and secret, approved daily on Groww | 6:00 AM | Needs Groww's trading API plan |
| ICICI Direct (Breeze) | App key, secret key for the portfolio, then logs in on ICICI | Midnight | Without the secret key only live market data can use the login |

For Zerodha, Upstox and ICICI the user registers the redirect URL shown on the page,
`https://<site>/api/brokers/callback/<broker>`.

## Before other people use it

- These keys are meant for their owner. Zerodha asks platforms that serve several users to
  [write to them first](https://kite.trade/forum/discussion/15842) (kiteconnect@zerodha.com). Check the other
  brokers' terms before inviting people.
- Placing orders is a different step. Brokers require a static IP address for order APIs, which this Vercel
  deployment does not have, and Indian rules for algo providers apply.
- Angel One is not offered: its [SmartAPI moderator says](https://smartapi.angelone.in/smartapi/forum/topic/5671/asking-for-static-ip-for-getting-api-for-historical-data)
  every SmartAPI call needs a registered static IP.

## What is stored

A broker key and login can usually trade, even though this page never does. Both are encrypted with
AES-256-GCM under a key derived from `BROKER_ENCRYPTION_KEY` (or `AUTH_SECRET`), bound to one user and one
broker, and never sent back to the browser. Passwords, PINs and one time codes are typed only on the broker's
own page. Disconnect deletes the row. Changing the secret means users save their keys again.

The portfolio itself is read on request and not stored.

## Not verified

The clients were written from each broker's public API documents and tested against simulated replies only.
None has been run with a real account. Whether every broker accepts calls from the server's region, and whether
ICICI's static IP rule covers read calls, is also unknown until tried.

## Code

`apps/web/src/lib/brokers/`: `adapters.ts` (one client per broker), `store.ts` and `vault.ts` (storage),
`flow.ts` (login), `http.ts`. `breezeLive(userId)` in `store.ts` gives the live market page today's ICICI
session.
