# Dhan minute history

`services/engine/engine/dhan_history.py` downloads 1 minute history from Dhan's Data API into a private Hugging Face
bucket (100 GB free). Backblaze keeps the database backups, live recordings and bulk run results.

**Not tested live yet.** It was built from Dhan's documentation and tested against a simulated Dhan. The `sample`
action is the first real test, so run it before the full download.

## Order of work

1. Add the repository secrets `HF_NAMESPACE`, `HF_BUCKET`, `HF_S3_ACCESS_KEY_ID`, `HF_S3_SECRET_ACCESS_KEY`.
2. Actions, **Dhan history**, action `check-storage`. This needs no Dhan account.
3. Only now pay for the Dhan Data API. Add `DHAN_CLIENT_ID` and `DHAN_ACCESS_TOKEN`. The token lasts 24 hours.
4. Action `sample`: a few recent days and a few days from 5 years ago, into a temp folder. Check the report: the
   session should open at 09:15, and both periods should have rows.
5. Action `download`. If it stops at its time limit or the token expires, renew the token and run it again. It
   continues from where it was. Later runs fetch only new days.

## What is and is not covered

| Data | Coverage | Stored as |
| --- | --- | --- |
| Nifty, Bank Nifty, Sensex values | 5 years | `bars/market=<nse or bse>/symbol=NIFTY/timeframe=1m` |
| NSE stocks | 5 years where the stock existed | `bars/market=nse/symbol=<symbol>/timeframe=1m` |
| Index futures | only contracts that have not expired | `symbol=NIFTY_FUT_<expiry>` |
| Index options | 5 years, near and next weekly and monthly expiry | `options_rolling/...` |

- **Options are rolling series.** "ATM+2" is always two strikes above the current price, so its strike changes during
  the day. Each row holds the real strike. To follow one contract, filter on the strike, and expect gaps once it leaves
  the window of 10 strikes each side (3 for the next expiry). A backtest that holds an option through a large move
  can lose sight of its price, so it must not treat the missing rows as "no trade".
- **The expiry date is not in Dhan's answer.** Rows hold `expiry_flag` and `expiry_code`. Exact dates need the exchange
  calendar and are not filled in by guesswork.
- **Which stocks.** Every NSE company share that was among the 1,000 most traded by value (close x volume) in any of the
  five 12 month periods, so the list is longer than 1,000. It is chosen on the first download and saved in
  `dhan/universe.json` with each year's list. To avoid hindsight, a backtest should use the list of the year before.
- **Delisted stocks are missing,** because Dhan lists only active ones. Backtests still look somewhat better than they
  would have been.
- **Price adjustment is unknown.** Dhan's pages do not say if minute bars are adjusted for splits and bonuses. Check a
  stock with a known split before using the data across that date.
- Bars with impossible prices are left out, never repaired. The count is in `dhan/ledger.json`.
- S&P and Nasdaq futures and expired index futures are not in Dhan and need other sources.
- The web app and the bulk backtests still read the older bucket. Pointing them here is a separate change.
