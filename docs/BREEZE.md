# ICICI Breeze

Two uses: 1 minute history into the private Hugging Face bucket (`services/engine/engine/breeze_history.py`) and a
live five level order book (`services/quotes`, see its [MARKET.md](../services/quotes/MARKET.md)).

**Not tested live yet.** It was built from ICICI's documentation and SDK and tested against a simulated Breeze.

## What Breeze gives

| Question | Answer |
| --- | --- |
| Historical order book | None. History is open, high, low, close, volume and open interest |
| Live order book | 5 levels each side, over a stream |
| 1 minute history | ICICI support has said from 2011. Marketing pages say 3 years of 1 second data. `sample` checks 5 years |
| Limits | 100 calls a minute, 5,000 a day, 1,000 bars a call |
| Splits and bonuses | Prices are not adjusted |

## Set up

1. In [Breeze](https://api.icicidirect.com/apiuser/home) create an app. A static IP is for orders.
2. Add the repository secrets `BREEZE_KEY` and `BREEZE_API_SESSION`. For the session, open
   `https://api.icicidirect.com/apiuser/login?api_key=<your key, URL encoded>`, log in, and copy the `apisession`
   value from the address you land on. It lasts until midnight at most, so renew it on each day you run a download.
3. The `HF_*` secrets are the ones the Dhan download uses.

The secret key is never needed, and without it no order can be placed.

## Download

Actions, **Breeze history**:

1. `sample` first. Check that both periods have rows, that sessions open at 09:15 and that each expired future was
   found. If GitHub's servers cannot reach ICICI, run the same command on your PC.
2. `download`. When the day's 5,000 calls run out, renew the session tomorrow and run it again.

| Dataset | What | About how many calls for 5 years |
| --- | --- | --- |
| `indices` | Nifty, Bank Nifty, Sensex values | 2,200 |
| `futures` | expired index futures, one contract a month, near month by default | 3,800 including finding the expiry dates |
| `stocks` | only the symbols you name in `stocks` | 750 per stock |

These are estimates from the code, not measured. Options are left to the Dhan download.

## Where it is kept

- `bars/market=nse_breeze` and `bars/market=bse_breeze`, apart from Dhan's `nse` and `bse`, so sources never mix and
  can be compared.
- A future is `NIFTY_FUT_<expiry>`. The expiry is found by asking Breeze which day the contract's daily bars stop.
  If that is not exactly one day, the month is reported under `missing_expiries` and nothing is guessed.
- `quality/breeze/<market>/<symbol>.json` flags gaps and mismatches, with the flags described in
  [DHAN_HISTORY.md](DHAN_HISTORY.md). Nothing is filled in.

## Running it again

- A finished month is skipped. A day that has a daily bar but no minute bars is asked again, up to twice once it is
  over 30 days old, then left flagged in the quality report.
- An empty answer about days over 30 days old is remembered. `--retry-empty` asks again (command line only).
