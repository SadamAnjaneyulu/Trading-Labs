# Connector: run a strategy on a futures platform

The connector is a small program on **your own computer**. It watches live bars, applies the same rules as the
backtest (`services/engine/engine/live.py`) and places orders on NinjaTrader 8 or TopstepX. The website never
sends an order.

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
- After a restart it reads today's fills and resting orders first, and replaces a missing stop.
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
