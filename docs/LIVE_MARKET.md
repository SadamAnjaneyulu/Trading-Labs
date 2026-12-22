# Live market: options

`/app/charts`, tab **Live options**. It reads market data only and places no orders.

| Market | Source | What the user does |
| --- | --- | --- |
| India: Nifty, Bank Nifty, Sensex, Fin Nifty | ICICI Breeze stream, held by the server | Connect ICICI on [Brokers](BROKERS.md) with the app key and log in each day. The secret key is not needed |
| Crypto: BTC, ETH, SOL, BNB, XRP, DOGE | Binance European options, read by the browser | Nothing |

## What is shown

| Number | How it is made |
| --- | --- |
| Implied forward | Put call parity, median over the five strikes where call and put are closest |
| IV | Black 76 on the bid ask mid. The smile and surface use the out of the money side |
| Greeks | Black 76 at that IV. Breeze sends neither IV nor Greeks |
| Book imbalance | (bid size − ask size) ÷ (bid size + ask size), over up to five levels |
| Heston | Fitted to the current mids (Levenberg Marquardt, error divided by vega). One expiry by default |
| Market less model | Mid less Heston price, marked only beyond half the spread. Hidden as a signal when more than a third of quotes are marked, because then the model does not fit |
| GARCH | GARCH(1,1), normal likelihood, on daily closes (at least 250) |
| Monte Carlo | 20,000 seeded paths: GARCH with no drift, and Heston with the fitted parameters |

All of it is computed by the engine (`services/engine/engine/options.py`). The risk free rate is editable and
starts at 6.13% for India (91 day Treasury bill, RBI auction of 16 December 2026) and 0 for crypto.

## Limits

- **Not yet tried against ICICI.** The Breeze stream, instrument list and daily prices are written from ICICI's
  `breeze-connect` SDK and documentation and tested with a stand in socket. The first real login is the first test.
- Binance was checked with cached public replies and stand ins. Whether it answers a browser on the deployed site
  has not been seen.
- A gap between market and model is not an edge. Nothing here has been tested for profit after costs.
- Nor has book imbalance been tested as a predictor.
- Exchange holidays are not counted in the trading days left.
- Outside 09:15 to 15:30 IST the India stream sends nothing.
- India watches 20 strikes each side of the underlying (12 for the later expiries). It starts around yesterday's close
  and moves the window, at most once a minute, when option prices show the underlying more than 10 strikes away.
- The India page holds one server function for as long as it is open (a new one every five minutes), which uses
  the hosting plan's function hours. Pause or close it when not watching.
- Books are five levels deep at most. Crypto reads books for 10 strikes each side of the money
  every 10 seconds, to stay under Binance's limit of 400 request weight a minute.
