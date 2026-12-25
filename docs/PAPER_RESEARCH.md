# Paper trading and visual research

## Test an idea

Choose **Strategies → Test an idea**. Describe the instrument, rules, bar size, dates, trading session and out-of-sample boundary. Load the editable example for a starting point. Check that the agent finds suitable history and uses realistic execution costs. Read the run results to confirm what actually ran. A configured model and desk admin access are required for the in-app agent.

Use **Save as strategy** on your message, choose a name and market, and review the notes. This creates an Idea record without attaching unverified results. The research ledger holds the runs. Use **Enter strategy manually** for direct entry and **Performance** for saved trade histories.

## Attach a paper or a picture

The **+** beside Send in the agent chat takes a PDF, a text file or a picture (PNG, JPEG or WebP). A PDF's text is taken out in the browser, so the file is never uploaded. A picture is shrunk in the browser to a JPEG of at most 1600 pixels a side and sent once with the question. It is not stored. Only Gemini reads pictures here, so a picture needs the Gemini key, and Google's free plan may use what it is sent to improve its products. Either way the agent lists up to four ways to test what it read, and nothing is tested until you press one.

## Follow or replay the market

In **Markets → Past days** choose **Recorded volatility** or **Recorded order book**. **Live feed** polls for your latest snapshot every five seconds. For Groww, connect through [Data → Groww live](GROWW_LIVE.md) to collect in the cloud and save to the storage bucket. The [optional runner](../services/quotes/MARKET.md) supports Groww and Zerodha. The latest snapshot per owner, provider, instrument and chart is stored in Postgres. Quotes older than 30 seconds for depth or 90 seconds for IV are marked stale. A receipt time tells you when the collector saw the response. Individual quotes can be older.

The browser keeps up to 300 depth or 20 IV observations. Save this buffer as CSV before switching streams or leaving the page. The buffer restarts on a new UTC day, a change of depth count or an IV grid exceeding 120 strikes, 60 tenors or 3,600 cells. Groww cloud archives are independent of this buffer. Separate sessions and option sides. This sampled feed cannot reconstruct every order event.

In **Historical replay**, select a Groww recording from storage, choose a session file from the runner or **Try sample replay**. Scrub the time slider, play at a selected number of samples per second, or inspect the final observation. Paste a single snapshot only when you want to check a specific quote. Local files stay in your browser. The charts support up to 8 MB, 100,000 rows and 5,000 snapshots per session.

- For depth, compare the next midpoint change after imbalance above 20%, below −20% or in between. Replay reveals only completed pairs through the current cursor. Long gaps are excluded. Compare the size of those moves with spreads and fees before pursuing a strategy. Only matched event data can help test a replenishment hypothesis.
- For IV, compare the surface with the previous observation and the adjacent strikes. Keep the same underlying, option side and expiry dates throughout a session. Every frame shares the recording’s strike grid and color scale. A blank cell means that quote is missing. The full recording sets the display range, so avoid using the replay as a blind test of future price action.

## Start without a broker

Create a strategy and choose **Trade → Paper trading**. A manual book works with your own two-sided prices. Try a synthetic book with tick 0.25, point value 10, round-trip fee 1 per unit, one tick of slippage per side, maximum two units and a daily stop of 100. Queue one buy, then send bid 100 and ask 100.25. The entry should be 100.50. Queue a close and send 102 and 102.25. Net P&L is 11.50 account units. Export the closed trades to **Performance** as a paper history on a test strategy. A forward import replaces the existing snapshot.

Each book is isolated by strategy, provider and instrument. Only one open position and one queued instruction are supported. Simulated market orders fill in full on the first eligible later quote, paying the spread, configured slippage and fees. A quote more than 30 seconds old, more than two seconds ahead, off tick or out of order is rejected. A signal expires after 60 seconds, checked on the next quote. Refresh the page to see asynchronous changes. The server checks an incrementing version so racing requests cannot fill the same instruction twice.

The loss stop tests liquidation P&L on each accepted quote and blocks new entries after a breach. Books reset at midnight in Kolkata for INR and 17:00 Chicago for USD. The last observed liquidation mark is the reference for carried exposure. Stops cannot act while the feed is down or between samples. The simulator excludes partial fills, queues, margin, exchange price bands and funding. Never rely on its stops to protect a broker position.

## Connect a quote source

Use the separate Node 22 runner in `services/quotes` on a machine permitted by the provider. Vercel serves the UI and stateless API. Do not put broker tokens in Vercel client code, the book form or version control. The runner uses authorized market data only. It cannot submit broker orders, import broker balances or place trades in a firm's own simulator.

1. Confirm account entitlements, algorithm and redistribution policies, hosting restrictions and request limits with the broker or firm. Obtain a current session through its approved authentication flow. No credentials ship with the app.
2. Create a book with the provider and exact instrument key. Copy its book ID. Use the contract month rather than a continuous futures symbol. Confirm lot multiplier and current tick size for every contract.
3. Set `LAB_ORIGIN` to your trusted HTTPS Trading Labs origin, `BOOK_ID` to that ID and `LAB_KEY` to a dedicated Trading Labs admin API key from Settings. The existing admin key also permits research operations. Keep it private and revoke it when unused. Supply the provider settings below through your local secret manager. Keep clocks synchronized.
4. In `services/quotes`, run `npm ci`, `npm test` and `npm start`. One process samples one instrument. `INTERVAL_MS` defaults to 5,000, bounded from 1,000 to 30,000. Compare the first timestamps and spreads to the provider terminal before sending any paper signals. Restart with renewed credentials after expiry. Stop the runner when the market closes.

| Provider | Instrument key | Environment variables | Data |
| --- | --- | --- | --- |
| [Groww](https://groww.in/trade-api/docs/curl) | Exchange and trading symbol such as `NSE:RELIANCE` or `NSE:NIFTY26DECFUT` | `GROWW_API_KEY`, `GROWW_API_SECRET`, with the key approved for the day | Full quote snapshot, top bid/ask, last trade time |
| [Zerodha Kite](https://kite.trade/docs/connect/v3/market-quotes/) | `NSE:INFY` or exact exchange trading symbol | `KITE_API_KEY`, `KITE_ACCESS_TOKEN` | Full quote snapshot and exchange timestamp |
| [ICICI Direct Breeze](https://github.com/Idirect-Tech/Breeze-Python-SDK) | `NSE|ICICIBANK|cash` or `exchange|code|product|expiry|right|strike` with the documented expiry format | `BREEZE_KEY`, `BREEZE_SECRET`, `BREEZE_SESSION` (the authenticated base64 session token accepted by X-SessionToken) | Best prices with last traded time. History and the 5 level book: [BREEZE.md](BREEZE.md) |
| [ProjectX / TopstepX](https://gateway.docs.projectx.com/docs/realtime/) | Exact ProjectX contract ID | `PROJECTX_TOKEN` | SignalR market hub, sampled GatewayQuote events |

Groww and Breeze last-trade times may lag changed quotes. The runner drops unchanged timestamps and stops after five consecutive polling errors. ProjectX samples the latest quote and resubscribes after reconnect. It targets the TopstepX market hub specifically. Confirm your firm's endpoint before use. No external account or live data subscription was used for the fixture tests.

### Send strategy signals

An external strategy can use the authenticated paper API. Use the same Bearer header as the [research API](API.md). GET `/api/v1/paper` returns your books, current versions and latest states. POST to that path using a JSON body like the following, replacing the fields with your book values.

```json
{
  "bookId": "your-book-id",
  "provider": "Zerodha",
  "symbol": "NSE:INFY",
  "version": 4,
  "command": { "kind": "order", "order": { "side": "buy", "units": 1 } }
}
```

Use buy, sell or close. Close always flattens the full position. Cancel a pending signal with `{"kind":"cancel"}`. Signals require the latest version. A conflict returns 409. Re-read the book and check its pending signal before deciding whether to resubmit. Quotes use the same envelope without version, with `{"kind":"tick","quote":{"at":"2026-01-02T04:00:00Z","bid":100,"ask":100.25}}`. Replace the timestamp with the actual exchange time. The API checks provider and symbol against the stored mapping. A source label alone cannot attest data provenance.

## Read the research views

| Question | View and interpretation | Main limitation |
| --- | --- | --- |
| Did costs erase the edge? | In **Research → Performance**, compare the same initial capital and calendar before and after adding cost per trade. Look at underwater duration, lower-tail days and monthly concentration. | Fixed capital and closed daily balances. Daily VaR is minus the 5th percentile and expected shortfall is the negative mean at or below it. Neither limits future losses. |
| Are high scores useful? | **Factors** computes daily Pearson and average-rank Spearman correlations with subsequent returns, plus 1, 5, 10 and 20 session decay. Examine ordered quintiles and the net top-minus-bottom spread. | Scores must precede each executable price. Overlap, corporate actions, survivorship and many tested factors can distort results. A balanced panel is required. |
| Does the path look directional? | **Market regime** reads the existing lake, reduces bars to session closes and uses trailing absolute net log change divided by total absolute log movement. Compare to annualized sample volatility. | A range can be volatile. A regime label does not determine whether option premiums are expensive. Future realized volatility, skew, costs and tail exposure matter. |
| Is implied volatility unusual? | **IV surface** takes days, strike and annualized IV in percent. Compare the same snapshot and side. Rotate the surface and inspect the table. The local screen flags deviations of at least two points from linear interpolation between adjacent strikes. | A marked cell can reflect stale quotes or normal curvature. Check spreads and timestamps. The view requires IV inputs and does not infer them from option prices. |
| What liquidity is visible? | **Order book** accepts best-first bid price, bid quantity, ask price, ask quantity. Compare cumulative sides. Imbalance equals bid minus ask size divided by their sum. Microprice weights the top prices by opposite-side size. | A snapshot cannot establish hidden orders, cancellations or fills. Event-level depth and prints are required for replenishment studies. |
| Is my parameter choice stable? | Two numeric parameters varying independently in an agent backtest produce a grid of Sharpe values. Validation uses the training scores. The walk-forward plot shows later fold returns. | Sparse cells stay empty. A broad plateau is still subject to selection bias. |

Performance computes a 20-day diagnostic automatically on trade imports. Performance and regime plots use numeric engine outputs. The browser computes depth and IV directly from each snapshot. **Download numbers & settings** preserves chart inputs or identifiers, hashes and numerical outputs. The last 1,500 observations are displayed for performance and regimes. Retain original CSVs and immutable versions of the lake to reproduce an analysis after re-ingestion. The charts workspace does not independently archive the raw lake. Factors take a pasted panel. Depth and IV use live or local observations. Only OHLCV uses the existing storage path. See [data architecture](DATA_ARCHITECTURE.md).

The [quant-formulas-trading reference](https://github.com/DipperPol/quant-formulas-trading) was reviewed at commit 1c143fb. The risk and market-making modules informed the choice of diagnostics. The calculations here are independent and reuse the existing engine conventions. No third-party agent instructions or runtime dependency were imported.

## Compare evaluation paths

Open **Prop desk → Compare rules**. Select USD exchange-day backtests, their size multipliers, a common start date, deadline and up to four rule sets. Enter current US futures firm terms in **Prop sim** and save each rule set before comparing. Saved rules retain their own size. Verify denomination because older saved presets have no currency metadata.

The built-in [FTMO 2-Step](https://ftmo.com/en/trading-objectives/) and [The5ers High Stakes New](https://the5ers.com/high-stakes/) examples use the standard 10% then 5% targets, static 10% floor and 5% daily loss assumptions. FTMO requires four traded days. The5ers requires three days at least 0.5% profitable. Simulations approximate these from day-end outcomes and count each phase independently. Variants, country-specific terms, time zones, open equity and inactivity can invalidate comparisons. These are illustrative programs separate from US futures routing.

The engine aligns calendar days, includes flat days, requires 30 shared days and 10 active days per candidate and simulates 3,000 paths per pair with seed 1. It uses circular day blocks, the shorter of the user's deadline and any rule limit, and one attempt per path. It sorts by the lower 95% Wilson bound for passing, then by breach rate. This interval covers Monte Carlo noise only. Check the validation badge and test a frozen choice on fresh evidence. A high simulated probability does not validate a strategy.

Select **Strategy to inspect** under a result table to compare different strategies at the same day on the curve. If the deadline is shorter than the required number of qualifying days, the pass probability and both bounds are exactly zero. The desk still measures breaches through that deadline. For example, a three-day deadline rules out the four-day FTMO example regardless of strategy returns. An eligible plan can also show zero simulated passes, but its upper bound may be positive.

## Release

The migration `20261221030000_market_frame` adds the owner-scoped MarketFrame table for the latest market samples. The migration `20261221020000_paper` adds PaperBook and PaperEvent tables with cascading strategy ownership. Apply it to an isolated preview DB, point the web preview at the matching engine, then verify manual fills, role isolation and exports. The production web build runs Prisma migrations automatically. The quote runner is a separate, optional process. No new storage permissions or credentials are required.
