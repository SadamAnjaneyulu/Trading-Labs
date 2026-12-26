# Coinbase crypto data

Crypto on the desk is Coinbase spot. Free public market data, no account or API key, and nothing can place an order.

| Market key | What it is | Stored | History |
| --- | --- | --- | --- |
| `coinbase` | Spot pairs against USD: `BTC-USD`, `ETH-USD`, `SOL-USD`, `XRP-USD`, `DOGE-USD` | 1m, 1h, 1d in the lake | from each pair's listing on Coinbase (BTC-USD in 2015) to yesterday, topped up every day |

Other bar sizes (5m, 15m, 4h and so on) are built from the stored ones by the lake's resampler. A pair is written the
way Coinbase writes it; `btc`, `BTCUSDT` and `btc/usd` all mean `BTC-USD`. BNB is not listed on Coinbase.

## Where it comes from

- **History:** Coinbase Exchange's public candles, `GET https://api.exchange.coinbase.com/products/<pair>/candles`,
  at most 300 bars a call and 10 calls a second for each address. The **Coinbase history** workflow
  (`.github/workflows/coinbase-history.yml`, `engine/coinbase.py`) runs at 00:20 UTC every day and adds the bars that
  closed since the newest stored one. The first run loads each pair from its listing and takes a few hours for BTC-USD.
  Run it by hand from the Actions tab to start; type `check` as the pairs to read and compare without storing.
- **Live chart:** Coinbase Advanced Trade's public candles, 350 a call. 3 minute and weekly bars are joined from
  1 minute and daily ones.
- **Live order book:** Coinbase Advanced Trade's public WebSocket, `wss://advanced-trade-ws.coinbase.com`, channels
  `level2` and `market_trades`, straight from your browser. No key.
- **Options:** Deribit's public API, no key (Coinbase owns Deribit). BTC and ETH options are quoted in the coin and
  shown in US dollars at Deribit's index price; SOL and XRP options settle in USDC. DOGE has no options.

## Order book

Level 2: the total size at each price. The feed sends the whole book first, then every change. Every message on a
connection is numbered; if one is missed, the page opens a new connection and starts from a fresh book instead of
showing a wrong one. Heartbeats keep a quiet connection open.

- The heatmap shows resting size by price and second. Below it are the lean, `(bids - asks) / (bids + asks)`, and what
  traded. Coinbase names the maker's side of a trade, so a `SELL` maker is counted as a buy that crossed the spread.
- The signal test compares four signals with the move over the next 1 to 60 seconds of what the page has collected. It
  is a first look.
- The page keeps one hour in the browser and nothing on a server. **Save CSV** keeps it: the best 20 levels a side, once
  a second.

**Level 3** (every single order) is only on Coinbase Exchange's `full` and `level3` channels, which need a Coinbase
Exchange API key (key, secret and passphrase, from an Exchange account at exchange.coinbase.com). An Advanced Trade key
does not give it. Read 26 Dec 2026 from Coinbase's Exchange WebSocket docs.

There is no free order book history on Coinbase, so the order book history study that ran on Binance's archive is gone.

## Rules

- Only closed bars are stored. The bar still forming is never used in a backtest.
- A session is one UTC day; a year has 365 days.
- Coinbase publishes no bar for a minute without trades, so those minutes stay missing. Nothing is filled in.
- Earlier tests, held back days and tries on Binance's `BTCUSDT` (spot or perpetual) count for Coinbase's `BTC-USD`:
  the same coin over the same days is not new data.

## Costs

A test given no fee is charged 0.10% of value on each fill, Coinbase Advanced's lowest spot tier taker fee for India and
other international markets (US: 0.90%). This was read from a CryptoDaily report of the 16 Sep 2026 fee change, because
Coinbase's own fee page could not be read when this was written. Check it against your own account and save the
instrument with your rate if it differs. There are no crypto perpetuals, so there is no funding.

## Time of day study

`python -m engine.intraday_bias BTC-USD 2026-12-21`, or the **Intraday bias study** workflow, tests every 5 minute slot
of the UTC day over a year of Coinbase spot bars from the lake: 2,210 tests in 5 groups, each held to the largest result
random signs give. The fixed plan is at the top of `engine/intraday_bias.py`. The earlier run on Binance's BTCUSDT for
the year to 2026-12-21 found nothing that passed; the same coin and days on Coinbase are not a fresh test of that plan.

## Binance

Binance is kept for one thing only: the frozen BTC exam of the Next 15 minutes study (`engine/next15_markets.py`), which
was planned on Binance's USD-M perpetual and reads its public archive through `engine/binance.py`. Running that exam on
Coinbase spot would be a different test.
