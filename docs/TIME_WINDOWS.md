# Time windows

Research, Time windows. Pick a market, a window length, the times and the days, and get one row per window for all
days and for each weekday. No AI model is involved: `services/engine/engine/window_study.py` answers.

## Rule

One trade a window a day: in at the open of the window's first minute, out at the close of its last. No stop, no
target. A window without either bar is left out.

| Market | Traded as | Hours | Costs |
|---|---|---|---|
| ES, NQ | front contract as traded, rolls only between sessions | 09:30 to 16:00 New York | $5.14 a round trip and 2 ticks slippage a fill |
| NIFTY, BANKNIFTY, SENSEX | at the money call, put or both (nearest expiry, a new strike every window) | 09:15 to 15:30 India | 1 point slippage an order and published charges, at today's rates and lot |
| NIFTY, BANKNIFTY, SENSEX | the index | 09:15 to 15:30 India | none: it cannot be traded |

ES and NQ leave out New York stock exchange holidays and the windows from 13:00 on its half days (calendar to
2026-12-31). Return is the sum of each trade's profit as a % of the price at entry, no compounding.

## Guards

- Days held back for the final exam are never read. The range is cut before the first one, and the page says so.
- Every run is saved under Runs. Each row with a trade counts as a try, and the days count as seen.
- ES and NQ trades, wins and returns are counted a second way, and the page shows how many rows differ.
- US futures data is licensed, so only admins can run ES and NQ.

## Reading it

With hundreds of rows, the best of them look good partly by luck. A row is something to test on unseen days, not an
edge.
