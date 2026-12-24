# Brokers

Two pages. `/app/brokers` is where any signed in user connects and disconnects their own brokers.
`/app/portfolio` shows the account balance, positions and P&L, today's orders and holdings from those brokers. Both
only read. There is no code that places, changes or cancels an order.

| Broker | What the user gives | Login ends (IST) | Notes |
| --- | --- | --- | --- |
| Zerodha (Kite Connect) | API key and secret, then logs in on Zerodha | 6:00 AM | The free Personal plan covers holdings, positions and funds |
| Upstox | API key and secret, then logs in on Upstox | 3:30 AM | |
| Dhan | An access token from Dhan Web | Up to 24 hours | Current prices need Dhan's Data API plan |
| Groww | API key and secret, approved daily on Groww | 6:00 AM | Needs Groww's trading API plan |
| ICICI Direct (Breeze) | App key, secret key for the portfolio, then logs in on ICICI | Midnight | Without the secret key only live market data can use the login |

For Zerodha, Upstox and ICICI the user registers the redirect URL shown on the page,
`https://<site>/api/brokers/callback/<broker>`.

## Staying connected

| Broker | What keeps it on | What the user still does |
| --- | --- | --- |
| Groww | The site logs in by itself with a saved [TOTP token](https://groww.in/trade-api/docs/python-sdk) | Nothing. With an API key and secret instead, approve the key on Groww each day; the site then picks it up by itself |
| Dhan | The site extends the running token with Dhan's [RenewToken](https://dhanhq.co/docs/v2/authentication/) | Paste a token once |
| Zerodha | Nothing: [the exchange requires](https://kite.trade/forum/discussion/11930/totp-automation) a manual login each day | One click a day |
| Upstox | Nothing for a portfolio. Its one year read only token needs a [static IP](https://upstox.com/developer/api-documentation/announcements/analytics-token-static-ip/) for account data, which Vercel does not have | One click a day |
| ICICI Direct | Nothing: the session ends at midnight | One click a day |

Renewal happens when a page needs the login. Dhan is also extended twice a day by a Vercel cron (`/api/brokers/renew`,
`vercel.json`). Renewing a Dhan token ends the old one.
Setting `CRON_SECRET` in Vercel limits that address to Vercel. A refused renewal is shown on the broker's card and not
retried for ten minutes. Automating a login with a saved password or PIN is deliberately not offered.

Groww's guides disagree on whether a TOTP token also needs a daily approval. This has not been tried on a real account.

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
broker, and never sent back to the browser. Passwords and PINs are typed only on the broker's
own page. A Groww TOTP secret, if saved, belongs to that API key and not to the account login. Disconnect deletes the row. Changing the secret means users save their keys again.

Portfolios are read on demand and are not stored on the server. ICICI market-only logins (no secret key) are not
read; they can open the [market monitor](LIVE_MARKET.md) directly.

## The Portfolio page

- **No account to show.** The page lists every broker with what it asks of you each day. A saved broker that has
  logged out is logged in from there in one tap (Dhan's pasted token is entered on the Brokers page).
- **On a phone** the P&L comes first, then the positions and orders, then the balances. With one account, what is
  available to trade is also shown next to the P&L.
- **Updates.** Every 15 seconds while the tab is visible, ICICI Direct every 60, because its 5,000 calls a day are
  shared with the live market pages. The box above the totals turns this off. After a failed read the last figures
  stay, are named as not up to date, and the broker is tried again after a minute.
- **P&L line.** Brokers give no history of the day's P&L, so the line is made from the page's own reads: it starts
  when the page is first opened that day, breaks where nothing was read for over 2.5 minutes, and a failed read adds
  no point. The totals are kept in the browser's local storage, one day at a time. "Highest seen", "lowest seen" and
  "down from high" are over those reads only.
- **Balance.** Shown per broker under the broker's own label. Balances are not added together: the brokers report
  different things (available to trade, clear cash, bank balance).
- **P&L.** Positions P&L is each broker's figure for today's positions; where a broker sends none the site works it
  out from average and last price (ICICI: open positions only). Holdings P&L covers rows with both a cost and a price.
- **Orders.** Today's order book, read with GET: Zerodha `/orders`, Upstox `/order/retrieve-all`, Dhan `/orders`,
  Groww `/order/list` (CASH and FNO), ICICI `/order` (NSE and NFO; BSE orders are not read). ICICI does not state the
  filled quantity, so it is the quantity less pending and cancelled, and zero when there is no fill price. Earlier days
  are not shown, and a broker does not say which strategy sent an order.

## Not verified

The clients were written from each broker's public API documents and tested against simulated replies only.
None has been run with a real account. Whether every broker accepts calls from the server's region, and whether
ICICI's static IP rule covers read calls, is also unknown until tried.

## Code

`apps/web/src/lib/brokers/`: `adapters.ts` (one client per broker), `store.ts` and `vault.ts` (storage),
`flow.ts` (login), `http.ts`. `breezeLive(userId)` in `store.ts` gives the live market page today's ICICI
session.
