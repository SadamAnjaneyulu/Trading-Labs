# Live market runner

Run `npm ci` in this directory with Node.js 22 or later, then start the feed with `npm run market`. The runner uses read-only market data endpoints and writes snapshots to your Trading Labs account for the live Order book and IV surface views. Run one process per configured stream. Paper trading uses its own runner.

| Environment variable | Value |
| --- | --- |
| `LAB_ORIGIN` | Trusted HTTPS Trading Labs origin. Local development also accepts HTTP on `127.0.0.1`. |
| `LAB_KEY` | Trading Labs admin API key from Settings. Supply it and the broker credentials through your local secret manager. |
| `MARKET_KIND` | `depth` or `iv`. |
| `MARKET_PROVIDER` | `Groww`, `Zerodha` or `ICICI Direct` for depth. IV uses `Groww` by default. |
| `MARKET_SYMBOL` | Exact stream key. Examples are `NSE:RELIANCE` or `NSE:NIFTY26DECFUT` for Groww depth, `NSE:INFY` for Kite depth, `NSE:2885` (exchange `NSE`, `NFO`, `BSE` or `BFO` and ICICI's instrument token) for Breeze depth and `NSE:NIFTY:CE` for Groww NIFTY call IV. Use `:PE` for a separate put stream. |
| `GROWW_API_KEY`, `GROWW_API_SECRET` | Groww API key and secret. Approve the key each trading day on [Groww's API keys page](https://groww.in/trade-api/api-keys). The runner logs in once and keeps the session in memory. |
| `KITE_API_KEY`, `KITE_ACCESS_TOKEN` | Zerodha credentials with access to full Kite quotes. |
| `BREEZE_KEY`, `BREEZE_API_SESSION` | Breeze app key and the `apisession` value from the day's login redirect. The secret key is not used, so the feed cannot place orders. A `BREEZE_SESSION` token also works; `BREEZE_API_SESSION` wins when both are set. |
| `MARKET_EXPIRIES` | IV only. A comma-separated list of 2–60 distinct active expiries in `YYYY-MM-DD` format from Groww's [instrument list](https://growwapi-assets.groww.in/instruments/instrument.csv). |
| `MARKET_LEVELS` | Depth only. Maximum paired levels, 1–50. All three vendors provide up to 5 and the default is 5. |
| `MARKET_INTERVAL_MS` | Delay after each poll, default 5,000 ms for depth and 15,000 ms for IV. Minimum 1,000 ms for depth and 3,000 ms for IV. |
| `MARKET_MAX_AGE_MS` | Optional stricter freshness window in milliseconds. Defaults and maximums are 30,000 ms for depth and 90,000 ms for IV. |
| `MARKET_CSV` | Optional local output path such as `nifty-ce.csv`. Use a separate path per stream. |

Set active expiries for your underlying and update the list as contracts roll. Expiry is measured in India calendar days, and same-day expiries are omitted. Groww supplies annual IV in percent, so `20` means 20%. The surface uses up to 60 strikes across the selected expiries. When there are more, it prioritizes strikes covered across more expiries and then strikes closer to a reported underlying price. Missing values are left empty. Depth uses the available paired bid and ask levels with their market quantities, starting at the inside market.

The runner uses a provider's quote timestamp when supplied, and local receipt time otherwise. Groww gives no time for the book itself, so its depth carries the local receipt time. IV expiries are requested in concurrent batches of up to eight and an assembled snapshot uses the oldest observation in the batch set. A local observation cannot determine the age of the vendor data behind it. Keep your clock synchronized and run during the instrument's trading session. Five consecutive failures stop the runner. If other processes share your provider credentials, coordinate them against the provider's account-wide rate limits. Groww allows 10 live requests a second and 300 a minute, and 150 logins a day, for all your programs together. [Groww API](https://groww.in/trade-api/docs/curl) · [Kite quote API](https://kite.trade/docs/connect/v3/market-quotes/)

## ICICI Breeze depth

Breeze pushes five levels over a stream, and the runner publishes the latest one each interval. Instrument tokens are in the `Token` column of [ICICI's security master](https://directlink.icicidirect.com/MotherAppMaster/SecurityMaster.zip). Breeze keeps no order book history, so only what you record with `MARKET_CSV` can be replayed later. This was built from ICICI's SDK and tested on simulated messages only.

## CSV replay

`MARKET_CSV` records snapshots after Trading Labs accepts them. There is one UTC timestamp followed by the numeric fields on each row, with no header. Rows with the same timestamp form one snapshot. Depth rows use `timestamp,bid,quantity,ask,quantity`. IV rows use `timestamp,days,strike,annualIvPercent`. Open an individual file in the matching replay view.

The recorder adds a numbered suffix when a file already exists, the UTC date changes, the depth level count changes, or a segment reaches the replay limits for size, rows, snapshots, strikes or expiries. Earlier files remain available for replay. The fixtures can be run with `npm test` without making broker requests.
