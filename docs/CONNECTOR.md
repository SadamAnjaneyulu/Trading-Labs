# Connector: run a strategy on a futures platform

The connector is a small program on **your own computer**. It watches live bars, applies the same rules as the
backtest (`services/engine/engine/live.py`) and places orders on NinjaTrader 8 or TopstepX. The website never
sends an order: at most it tells your computer to run or stop.

**Status:** tested against stand in platforms only. It has not run on a real NinjaTrader or TopstepX account yet.

## Before you start

- Check that your firm allows bots. Apex, Take Profit Trader, Alpha Futures and Phidias ban them (read
  24 December 2026; rules change).
- Topstep allows API trading only from your own computer (no VPS), and not on a Live Funded account.
- Windows with Python 3.12 or newer. In `services\connector`: `pip install -r requirements.txt`.
- Keep the computer on, awake, with its clock synced, for the whole session.

## NinjaTrader 8

1. Copy `ninjatrader\TradingLabsBridge.cs` to `Documents\NinjaTrader 8\bin\Custom\AddOns\`.
2. In NinjaTrader: New, NinjaScript Editor, press F5 to compile. The output window says
   `TradingLabs: listening`.
3. Copy `settings.example.json` to `settings.json` and edit it.
4. Run `python -m connector settings.json`.

Start on `Sim101`, NinjaTrader's simulator. Any other account needs `"armed": true`.

## TopstepX

1. Subscribe to API access and create a key in TopstepX under Settings, API.
2. In `settings.json` set `"platform": "topstepx"`, `"username"`, `"account"` (the account's name),
   `"instrument"` (the contract name, such as `MNQH7`) and `"armed": true`.
3. In the same window: `set TOPSTEPX_API_KEY=your key`, then `python -m connector settings.json`.
   The key is never stored in a file.

Start on a practice account.

## Run and Stop from the website

1. In the site's Settings, make an API key.
2. Add this to `settings.json`:

   ```json
   "site": { "url": "https://your-site", "run_from_site": true }
   ```

3. In the same window: `set TRADINGLABS_API_KEY=your key`, then `python -m connector settings.json`.
4. On the site, open Strategies, Live. Pick a stored US futures test, then press Run.

The site takes the strategy, bar size and hours from that test, so `strategy` and `session` in your file are not
used. Account, contract, size and loss limits come only from your file. A test runs only on its own market (a test
on NQ runs on NQ or MNQ). With `"run_from_site": false` the program runs the strategy in your file, and the site
shows it and can stop it.

- **Stop and flatten** reaches your computer within about 5 seconds, only while the site is reachable. Ctrl+C and
  the `STOP` file always work.
- If the program or the computer dies while running, it carries on when you start it again, until you press Stop.
  After Ctrl+C or a halt, it waits for a new Run.
- The program checks in every 5 seconds, which keeps the site's database awake. Neon's free plan allows about 400
  such hours a month, so close the program when you are not trading.
- Topstep requires orders to come from your own device and bans VPS, VPN and remote order relays. Orders here are
  made and sent by your computer, but a website Run button may still count. Ask Topstep support first, and keep
  `run_from_site` false for TopstepX until they agree.

## Settings

| Setting | Meaning |
| --- | --- |
| `strategy` | Template, bar size and every parameter, exactly as you tested it. `intraday` must be true |
| `session` | The hours of the data you tested on. `17:00` to `16:00` Chicago is the full CME day |
| `limits.contracts`, `max_contracts` | Size of each entry and the most ever held |
| `limits.daily_loss` | In account money, open position included. Reaching it flattens and stops for the day |
| `limits.flat_by` | Your firm's cut off, in session time. Positions are closed then |

## Stopping

Press Ctrl+C, or create a file named `STOP` in the run folder (`settings-run`). Both close the position the
connector opened and cancel its orders. Delete `STOP` before the next run.

## What protects you

- A stop (and target) rests at the platform after every fill, so it works if your computer dies.
- After a restart it reads today's fills and resting orders first, and replaces a missing stop, but only if the
  account still holds the trade.
- If you close its trade by hand, it cancels its own stop and target, so they cannot open a new position, and
  stops.
- A position it does not recognise, or a fill from a hand placed order in the same instrument, stops it.
- A bar seen more than 15 seconds late gets no entry.
- NinjaTrader only: if the connector goes silent, the add-on flattens the instrument after the flat-by time.

## Where live differs from the backtest

- Fills and slippage are the platform's. `fills.csv` records each fill beside the price the backtest assumes.
- Targets and stops are rounded to the tick.
- A `band_fade` bar that trades through both bands is skipped by the backtest; live, one order fills.
- The session end exit is sent 30 seconds before the close.
- If `flat_by` is earlier than the session close, the backtest held longer than you can. Test with the same
  hours you will trade.
- TopstepX is asked for news about once a second, so entries are a second or two late.

## Not supported yet

Strategies written as code (the agent's) and ML models, more than one strategy per account and instrument, and
swing positions held overnight.
