# Binance crypto data

Free public market data, read when it is needed. No account, API key or storage is used, and nothing can place an order.

| Market key | What it is | History | Newest bar |
| --- | --- | --- | --- |
| `binance` | Spot pairs, for example `BTCUSDT` | from the pair's listing, 2017 at the earliest | the last closed bar |
| `binance-perp` | USD-M perpetual futures | from 2019 at the earliest | the last day Binance has published, normally yesterday (UTC) |

Timeframes: 1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d, and 1s for spot. Resampling works as for stored bars.

## Use it

- **Crypto page**: live candles straight from Binance to your browser. It reconnects by itself and refills what it missed.
- **Agent, API and bulk runs**: give market, symbol, timeframe and a start date, as for any stored series.
- **Data page, Look at bars**: the same keys show the raw rows.

## Where it comes from

The engine reads finished months from Binance's public archive (`data.binance.vision`) and the current month from the
market-data-only API (`data-api.binance.vision`). Binance's futures API refuses US addresses, and the engine runs in the US,
so perpetuals stop at the last published daily file. The chart connects from your own browser, so it has live perpetuals
wherever Binance serves you.

Downloaded months stay in the server's temporary folder (up to 250 MB) while it is warm, so repeat runs are faster.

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

`python -m engine.binance`, or the **Binance check** workflow in GitHub Actions, reads real data, compares the archive with the live API
and times five years of 1m bars.
