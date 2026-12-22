# Binance crypto data

Free public market data, read when it is needed. No account, API key or storage is used, and nothing can place an order.

| Market key | What it is | History | Newest bar |
| --- | --- | --- | --- |
| `binance` | Spot pairs, for example `BTCUSDT` | from the pair's listing, 2017 at the earliest | the last closed bar |
| `binance-perp` | USD-M perpetual futures | from 2019 at the earliest | the last day Binance has published, normally yesterday (UTC) |

Timeframes: 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d, and 1s for spot. Resampling works as for stored bars.

## Use it

- **Crypto order book page**: the live level 2 order book, straight from Binance to your browser, and a test of months of order book
  history. See below. There is no price chart.
- **Agent, API and bulk runs**: give market, symbol, timeframe and a start date, as for any stored series.
- **Data page, Look at bars**: the same keys show the raw rows.

## Where it comes from

The engine reads finished months from Binance's public archive (`data.binance.vision`) and the current month from the
market-data-only API (`data-api.binance.vision`). Binance's futures API refuses US addresses, and the engine runs in the US,
so perpetuals stop at the last published daily file. The live order book connects from your own browser, so it has perpetuals
wherever Binance serves you.

Downloaded months stay in the server's temporary folder (up to 250 MB) while it is warm, so repeat runs are faster.

## Order book

**Live.** One snapshot (5,000 levels a side for spot, 1,000 for perpetuals), then every change, ten times a second. Each change must
join the one before; if one is missed, the page takes a new snapshot instead of showing a wrong book. Prices beyond the snapshot are
left blank, never guessed.

- The heatmap shows resting size by price and second. Below it are the lean, `(bids - asks) / (bids + asks)`, and what traded.
- The signal test compares four signals with the move over the next 1 to 60 seconds of what the page has collected. It is a first look.
- The page keeps one hour in the browser and nothing on a server. **Save CSV** keeps it: the best 20 levels a side, once a second.
  There is no free full history to go back to, so what is not saved is gone.

**History.** The only free history is `bookDepth`: total size within 0.2% (recent files) and 1% to 5% of the price, about every
30 seconds, perpetuals only, from 2023. Not single price levels. **Test the lean over months of history**, or the agent tool
`order_book_study`, samples the lean every 5 minutes and compares it with the return over the next 5, 15, 60 and 240 minutes:

- the sample at a time uses only what was published by then, and the return starts there;
- t uses samples whose returns do not overlap, and the pass level allows for the number of tests in the run;
- up to 120 days at a time; days missing from Binance are listed; every run goes in the research ledger, and a locked out of sample
  window on the same perpetual is refused;
- it is a statistical link before spread, fees and funding, not a strategy. Running it over many coins and periods is itself a search.

Binance's archive is licensed for non commercial use (CC BY-NC-SA 4.0).

## Time of day study

`python -m engine.intraday_bias BTCUSDT 2026-12-21`, or the **Intraday bias study** workflow, tests every 5 minute slot of the UTC day over
a year of spot bars: 2,210 tests in 5 groups, each held to the largest result random signs give. The 3 years before are used only to
check what the year found. The fixed plan is at the top of `engine/intraday_bias.py`. It is not written to the research ledger.

Run on BTCUSDT for the year to 2026-12-21: nothing passed. The largest slot average was 2.4 bps, against 10 bps to enter and leave a
perpetual with market orders. Only the size of the moves repeats (rank correlation 0.83 with the earlier years).

## Rules

- Only closed bars. The bar still forming is never used in a backtest.
- A session is one UTC day.
- Bars missing from Binance (exchange outages) stay missing. A whole file missing inside the history is an error.
- Single backtests take up to 2,000,000 bars, about 3.8 years of 1m. Resample or use a longer timeframe for more; bulk runs take 6,000,000.

## Limits of crypto results today

- **Fees** are a fixed amount per coin in the backtester, while Binance charges a percentage of trade value. Over years in which the
  price multiplied, one fixed number is wrong for part of the test.
- **Funding payments** on perpetuals are not included.

## Check it

`python -m engine.binance`, or the **Binance check** workflow in GitHub Actions, reads real data, compares the archive with the live API,
times five years of 1m bars and runs the order book study. It also keeps a live spot order book for 40 seconds and compares every price
level with a fresh one from Binance. Perpetuals cannot be checked live from there, because Binance refuses US servers.
