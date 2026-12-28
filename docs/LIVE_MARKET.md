# Markets

Open **Markets** at `/app/markets`. Open a group on the left (Indian indices, Indian stocks, Crypto, US indices, US stocks, US futures, US stored) and pick an instrument, or type its name in the search box. One group is open at a time. Each view is a tab: Day view, Option chain, Volatility surface, GARCH, Order book and Past days. Monte Carlo and Similar days were removed on 25 December 2026 after they failed outcome checks ([MODEL_CHECK.md](MODEL_CHECK.md), [MODEL_FIX.md](MODEL_FIX.md)). The address holds the instrument, so a page can be bookmarked. These pages are read-only.

| Venue | Available instruments | Feed and session |
| --- | --- | --- |
| India | Nifty 50, Bank Nifty, Sensex, Fin Nifty, Nifty Next 50, Midcap Select, Nifty India FPI 150, Bankex and BSE Focused IT. Cash indices, index futures and index options depend on listings. Stocks: search any NSE share. | Log in to ICICI Direct on [Brokers](BROKERS.md) each day. The app key suffices for market data. Breeze supplies one-minute bars and streams option quotes. Regular session runs from 09:15 to 15:30 IST. |
| Crypto | BTC, ETH, SOL, BNB, XRP and DOGE. USDT spot, USD-M perpetuals, COIN-M dated futures and European options depend on listings. | Public Binance data through the signed-in desk. The session starts at midnight UTC. Options refresh about every 15 seconds. |
| US indices | S&P 500, Nasdaq 100, Dow Jones, Russell 2000 and Cboe VIX | Yahoo Finance's chart endpoint, the one yfinance reads. Yahoo lists S&P, Dow and Nasdaq indices as real time and Cboe indices (VIX) as 15 minutes late; Russell is not on its list. One-minute bars once a minute, newest price every 5 seconds. Admins only. |
| US stocks | SPY, QQQ, DIA, IWM, GLD and five large shares by default; type any ticker in the group | Yahoo Finance. Yahoo lists Nasdaq as real time; its list has no NYSE row. One-minute bars once a minute, newest price every 5 seconds. Admins only. |
| US futures | ES, MES, NQ, MNQ, YM, MYM, RTY, M2K, GC and MGC, front contract | Yahoo Finance, CME and CBOT 10 minutes late, COMEX gold 30 minutes late. The page reads "10 min late" or "30 min late" instead of Live. Regular hours only, like stored futures. Admins only. |
| US · stored | Imported one-minute futures such as NQ, ES and YM, or equities such as Nasdaq and NYSE listings | Choose a stored series and date. The chart uses 09:30 to 16:00 New York time, including for futures. Overnight trading is excluded. |

### Live US feed

Code: `apps/web/src/lib/live/usLive.ts`, routes `/api/live/bars` (with `quote=1` for the newest price) and `/api/live/history`. Everything comes from Yahoo Finance's chart endpoint, the one yfinance reads, and needs no key. Regular hours only (09:30 to 16:00 New York time). Yahoo is unofficial and can limit or change without notice; it answered from Vercel's Mumbai and Singapore servers on 26 December 2026. Its free data is for personal use, so the routes serve it to `ADMIN_EMAILS` only.

CME futures have no free real-time API, so the US futures group is late by design. Real time needs a broker or prop account plus a paid API or data fee (for example Tradovate, tastytrade or TopstepX).
| Crypto | BTC, ETH, SOL, XRP and DOGE against USD, spot only. Options for BTC, ETH, SOL and XRP. | Spot from Coinbase, options from Deribit, both public with no key, through the signed-in desk. The session starts at midnight UTC. Options refresh about every 15 seconds. |
| US · stored | Imported one-minute futures such as NQ, ES and YM, or equities such as Nasdaq and NYSE listings | Choose a stored series and date. The chart uses 09:30–16:00 New York time, including for futures. Overnight trading is excluded. No US live feed is connected. |

### Desk price strip

The strip on the Desk needs no broker login. NIFTY, BANKNIFTY, SENSEX, the Nasdaq 100 (NDX), the S&P 500 (SPX) and gold (GC, the COMEX future) come from Yahoo Finance, and BTC from Coinbase. It reads again every 30 seconds. The line under each price comes from the price's own time: "live" within two minutes, "N min late" up to 45, then "as of" with the IST date and time. Yahoo lists NSE as real time and BSE as 15 minutes late, so Sensex can lag. NDX and SPX move only in New York cash hours. For anyone outside `ADMIN_EMAILS` the Yahoo prices read "admins only", and India shows the last close from their own ICICI login. Code: `apps/web/src/lib/live/tape.ts`.

## What to check at the open

1. Check the source and time through which bars are complete. For India the first 09:15 bar can appear after 09:16 IST. Missing bars break the line and suspend the regime and range.
2. **Today's levels** are fixed at the open and do not move. For Nifty they are the 9:15 forecast (1 and 2 standard deviations from today's open, filled in from ICICI's first bar). For other instruments they are how far price went above and below its open on past days (each passed on 1 day in 10).
3. **Update from now** is shown separately and is off until asked for. For Nifty it is the during the day forecast; for others it is how far price usually still goes from this minute, so those lines move with price.
4. **Opening range** adds the first 15 minute high and low and the previous close. The regime in the line above the chart compares absolute net movement with total absolute movement over the last 15–30 one-minute log returns. At most 20% is range-like, at least 50% is trending, and the middle is mixed. It describes what happened and is not a forecast.

The range uses the latest 20–60 complete prior sessions from a 100-calendar-day window ending before today or an earlier out-of-sample lock. It applies the 10th percentile of remaining lows and the 90th percentile of remaining highs, as returns from the same minute: from the open for today's levels, and from the latest close for the update. The coverage test starts with 20 days, adds one session at a time, and needs at least 10 test days. Realized volatility is the square root of summed squared log returns from the open, compared with the historical median. No overnight jump is included.

The engine needs matching one-minute history for the selected index, stock shortcut or spot pair. It uses the configured lake, or Coinbase on demand for crypto. Dated futures, US series and stocks that are not stored have no remaining-session estimate. The chart still works without the range.

## Live and stored data

Live pages show data up to now. Stored history holds what was last downloaded, and nothing downloads it daily. So the live forecasts (the 9:15 card, during the day, next 15 minutes, past day levels and Next session) read the latest finished sessions, up to 12 weekdays, from the signed in person's ICICI login and add them to the stored days for that request only. Nothing is written to storage. They are added only when they join on to the last stored day, so a gap is never skipped over. Without a login, or if ICICI fails, only stored days are used and the date they end on is shown. The stored-days GARCH page gets the same top-up for India; the VIX tab does not. A held back window still stops them.

## Charts

The Day view uses TradingView's lightweight-charts (Apache 2.0). Drag to move, scroll or pinch to zoom, drag the price scale to stretch it, and Reset view to go back. Candles, hollow candles, bars, line, area or Heikin Ashi, in 1, 3, 5, 15, 30 minutes, 1 and 4 hours, 1 day or 1 week, on a price, log or percent scale. Percent is counted from the first bar on screen. Heikin Ashi candles are averages, so the traded prices are written above the chart. The clock shows exchange time, and the time left in the current bar is written under the price on the price scale. Every level has its price on the axis and in the list under the chart, with a note saying what it rests on.

The bar on the left draws trend lines, rays, extended lines, arrows, horizontal and vertical lines, parallel channels, Fibonacci retracements, rectangles, text notes, freehand strokes, long and short positions (entry, stop, target) and a measure tool. A group shows the last tool picked from it and opens to show the rest. Click to place the points, drag a drawing or its handles to move it, and use Undo or Ctrl/Cmd+Z. Magnet snaps to a candle's prices. Lock, hide and clear all are on the same bar.

**Indicators** switches on volume, VWAP (from each session's start), VWAP bands, a volume profile of the session on screen (busiest price and the 70% value area), the previous session's high, low, close, profile levels, EMA 9 and 21, SMA 20 and 50, Bollinger bands and Supertrend on the price, and RSI, MACD, Stochastic, ADX and ATR in panes of their own. Volume at a price is an estimate: each candle's volume is spread evenly over its range. These describe what traded. None has been tested as a signal.

An index has no traded volume. Index charts take volume from the future that expires next and say which contract under the chart. VWAP and the profile are then the index's prices weighted by that volume. Before a contract became the nearest one it traded little. Daily and weekly index charts have no volume.

**2 charts** and **4 charts** add the same instrument on other timeframes. Drawings show on all of them and are edited on the main one.

**Compare** draws a second instrument of the same market over the chart, scaled to meet it at the first bar on screen.

**Replay** hides the bars after a chosen one and steps through them. Figures, forecasts and alerts beside and above the chart are hidden meanwhile. A longer bar still forming at that moment is left out of the other charts. Changing the timeframe ends the replay.

The **side panel** has today's figures, the levels and what they rest on, the five level book for a share, option totals from the feed the page already has open, and price alerts. Alerts are kept in this browser and checked only while the chart is open. Nothing is sent to a phone or email, and nothing places an order.

**Layouts** saves the timeframe, style, scale, indicators, forecast lines, number of charts and drawings under a name, with the account (30 at most). Drawings not saved in a layout are kept per instrument in this browser only.

Under the chart, **Full forecast** opens the 9:15 card, the next 15 minutes, the rest of the day, the next session or the past forecasts. The first three and the past forecasts are Nifty only, because they were tested on Nifty only.

Earlier bars come from `/api/live/history`: Coinbase for crypto, Breeze for India, the stored lake for US series. Breeze returns at most about 1,000 candles a call, so intraday timeframes reach back a limited number of sessions (about 6 for 1 minute, 36 for 5 minutes, 70 for 30 minutes and up).

When the market is shut, or today has no bars yet, India shows the last session that has them.

## Indian stocks

The search box finds any NSE share by company name, NSE symbol or ICICI code. It reads ICICI's daily security master. A stock opens with its bars and, while the market is open, ICICI's live stream: last price, the five best bids and offers with quantities, total waiting quantities and traded volume. ICICI does not send the orders behind a price or a history of the book. Nifty ticks from the same ICICI connection as its options. Bank Nifty is asked for under its NSE name, which ICICI does not document; if nothing arrives it updates once a minute, as the other indices do. The page says which ("Live" or "Live, once a minute"). Indian exchange holidays are not known to the clock.

## Next session

Opened under the chart on the Day view. It reads finished sessions only (stored, plus the ICICI top-up above), so it works when the market is closed. Today counts once the market has closed. It never reads from a held back out of sample date on. Look back 1 day, 3 days, 1 week, 1 month or 3 months. The maths is in `services/engine/engine/nextday.py` and `outlook.py`.

- **Expected move.** HAR (Corsi 2009) on each day's squared 5 minute returns plus the overnight gap, refitted daily on earlier days. Its QLIKE error is shown beside an exponential average, last month's average and yesterday. With India VIX stored, Nifty's forecast also uses it.
- **Probability levels.** The price reached by 1 day in 2, 4 and 10 on each side, from past highs and lows measured in forecast moves. Each is checked walking forward: how often it was reached against the odds stated.
- **Implied move.** India VIX divided by the square root of 252, with how often the close stayed inside it (Nifty, when India VIX is stored).
- **Last half hour.** Whether the first half hour, or the day so far, predicts the last half hour, before costs (India and US).
- **Gaps.** How often small, medium and large gaps carried on or filled.
- **Volume profile.** Most traded price and value area over the lookback, tested against random lines. Indices have no volume, so time at each price is used. It is called better only if luck gives the result less than 1 time in 60, because three levels are tried.
- **Ranges and probabilities.** Range for the next 5 sessions and plain counts with the number of days.
- **Not included.** Option open interest and dealer positioning by strike, a live option implied move, scheduled events, expiry day effects and other markets.

## GARCH

It reads finished past sessions (stored ones, plus for India the latest from ICICI), never today and never a held back out of sample window, so it works with the market closed. The maths is in `services/engine/engine/garch.py`, on the GARCH(1,1) fit in `options.py`. It forecasts the size of the next move, not its direction, and is meant for sizing risk.

- **Usual move.** HAR first (`nextday.har_forecast` on each day's 5 minute moves plus the overnight gap, scaled to a close to close move by the last 250 days), GARCH beside it. In the outcome checks HAR beat one flat volatility on NIFTY, BANKNIFTY and SENSEX; neither beat a plain 20 day average. GARCH's 2 sigma band held about 19 days in 20; its 1 sigma band held about 3 in 4, not 2 in 3.

- **3D bars.** One bar is the size of the real move in one equal part of one session (25 minutes for India, 30 for US shares, 60 for crypto and US futures). A day is a high volatility day when its forecast is above the volatility of the whole period, so no threshold was picked by hand. The line is the daily forecast scaled to one bar: `σ × √(mean squared bar move ÷ mean squared daily move)`. Overnight gaps count in the forecast and have no bar.
- **Bands.** Each day's move inside ±2σ, once with one constant volatility and once with that day's GARCH forecast. The fit has seen these days.
- **Risk limit.** The last ten forecasts and the next one against a limit the reader sets. It opens at the instrument's own average. Position size is limit ÷ forecast, at most full size.
- **After a shock.** The forecast for the following sessions, now and after a move of a chosen size.
- **Fair check.** From the 251st move on, the model is refitted every 20 sessions on earlier days only and scored on the next ones: days outside ±2σ and days worse than the 1.645σ loss, beside one constant volatility measured on the same earlier days.
- **Against options.** With a live option chain, GARCH volatility to expiry beside ATM IV.
- **Limits.** Falls and rises of one size count alike, shocks are taken as bell shaped, and it cannot see an event coming.

## Reading options

`MarketDesk` owns the instrument list and the tabs, and stays mounted while tabs change, so the feed opens once. It passes `LiveOptions` the `view` to draw. Every tab is listed before any quote arrives.

- **Day view** adds, under the session chart, how far the price can move: one and two standard deviations from the selected expiry's ATM IV, and one from GARCH. Both spread the variance until expiry evenly over the trading days left (`IV × √(T / days)`), and with a day or less left they describe the move to expiry. The 2 in 3 and 19 in 20 wording assumes a normal distribution. None of this has been tested against outcomes.
- **Pricing** compares the bid, ask and midpoint with a fair price from a smooth curve fitted to each expiry of the current chain. Select a strike to see the Greeks and available book. The forward comes from put-call parity. IV and Greeks use Black-76 at each strike's own implied volatility. Check the editable rate before interpreting prices.
- **Volatility** opens on a 3D surface that turns and tilts; the other view is a table of numbers with the same colours. The floor is strike as a percent of each expiry's forward against days to expiry on a square root scale. The sheet passes through every out of the money quote: a monotone cubic between strikes, a straight line in total variance between expiries, and nothing beyond the quotes. Crypto sends up to six expiries spread from the nearest to the furthest, India three. `lib/solid.ts` builds the sheet and `Surface3D` draws it with WebGL. The table keeps the 15 shared strikes nearest the money, so its range can be narrower. The notes compare near and later expiries, and state the selected expiry's skew now and at the previous close. A near-term premium can point to an event. Skew alone cannot establish direction.
- **Depth** shows visible size across up to five levels. Positive imbalance means larger displayed bids. This measure cannot identify hidden orders or predict whether resting orders will stay.
- **GARCH** shows GARCH volatility to expiry beside ATM IV. The saved snapshot identifies which chain and closes were used.

### Skew

Skew is (25 delta put volatility - 25 delta call volatility) / at the money volatility. Delta is the Black 76 forward delta, and the forward comes from put-call parity. A volatility between two strikes is read on a straight line, in delta for the 25 delta points and in strike for the money. Nothing is extrapolated: quotes that stop short of 25 delta give no figure. The live note reads the selected expiry from mid prices; `services/engine/engine/options.py` holds the calculation.

### Through the day

Indian markets only, on the Volatility view. **Load the day** reads ICICI's 1 minute history for the index, its nearest future and the strikes the 25 delta points can have passed through, for today once 9:20 has passed, else for the last session with candles. Readings are 9:20, 9:30 and every 15 minutes to 15:30, plus 15:45 when options traded that late. Nothing records in the background.

- A reading uses each contract's last trade in the 5 minutes before it. History has no bid and ask.
- Volatility and skew are brought to 7 days to expiry, on a straight line in total variance between the two expiries either side. An expiry that ends that day is not used.
- Open interest change is since 9:20, summed over the strikes read for the nearest of those expiries.
- One load uses up to 90 of ICICI's 100 calls a minute. On a very wide day the farthest strikes are left out and the page says how many.
- It describes the day. None of the columns has been shown to predict the next move.

The maths is `services/engine/engine/skew.py`; the fetch is `apps/web/src/lib/live/day.ts`. It has not been run against a live ICICI login, and whether ICICI returns today's candles while the market is open is not yet known.

**Live readings** (added 24 December 2026). Each options tab opens with one plain line or card that moves with the feed, and goes blank when prices are older than 30 seconds.

- Option chain: which strike stands furthest from the fair curve, or that none does.
- Volatility: the one day move option prices imply, and whether puts or calls cost more.
- GARCH: the move since the last daily close as a share of a usual day. The price now is the option implied forward less the carry to expiry, so it is not the index print.
- **Simulation to the close**: taken off on 25 December 2026. Checked on stored NIFTY, BANKNIFTY and SENSEX days up to 14 November 2024, it did not beat the site's touch odds, its odds above 70% came true about 61% of the time, and its close bands were no better than a plain normal band (`docs/MC_CHECK.md`). `lib/live/intraday.ts` still sizes the session for the GARCH tab when there are no option quotes.
- Volatility: odds of touching and of finishing beyond a price, within one day or by expiry. It is a closed formula on the at the money volatility (lognormal), so nothing is simulated. Touching starts at today's price; finishing is judged around the option implied forward. In the outcome check on NIFTY the finish odds held within 2 points and beat the same odds on GARCH volatility; the touch odds ran 5 to 8 points high.
- GARCH also shows what tomorrow's usual move becomes if today ends at the price now.

The pages built from stored days (GARCH history, India VIX against what Nifty did) and the Heston numbers are folded under "More" where a live reading exists. Stocks and US markets have no live reading, so their pages stay open.

The volatility surface keeps to expiries within 45 days, or the two nearest where there are fewer (Bank Nifty is monthly). Options exist for indexes only; stocks have no option readings.

**Fair curve.** Gaps are measured from a sixth degree curve through one expiry's out of the money implied volatilities, in strike distance counted in standard deviations (`ln(K/F) / (ATM IV √T)`), fitted to make the misses in price small (each volatility miss is multiplied by vega). It needs twelve quotes and says nothing about strikes beyond them. It replaced Heston as the comparison line on 24 December 2026. On 180 stored Nifty snapshots Heston's typical gap was 1.06 points; its shape could not follow the smile. On 358 snapshots, guessing a quote the curve was not fitted to, the typical miss was 0.19 points for this curve, 0.28 for a fourth degree one and 0.43 for SVI. Those snapshots use last trades, not bid and ask, from June 2023 to November 2024, Nifty only. The curve is not forced to be free of arbitrage, and a price gap is an in-sample residual. The curve is trusted when its typical (median) miss is within half the typical bid ask gap. A strike is flagged only when it is outside its own half gap and also over 3 times the typical miss, so a quote can sit outside its spread without a flag. The desk suppresses flags on stale or disconnected feeds, too few strikes or forward pairs, or an untrusted curve. This mark replaced the one third rule on 24 December 2026 at the user's choice. It is easier to pass, and it has not been checked on real bid and ask quotes, which are not stored.

**Heston** is fitted as well. It fed only the Monte Carlo tab, which was removed on 25 December 2026, so nothing uses it now. Its gate was: only when no more than a third of comparable quotes are outside their spread and no parameter is at a limit. With one expiry, it fixes mean reversion and long-run variance because a single smile provides little information about their evolution. Use **Fit Heston to all shown expiries** to include other maturities. Check spreads, costs, liquidity and subsequent outcomes before relying on any difference.

## Operating notes

- Deploy the engine with `/options/session-profile` alongside the web app. This change needs no database migration.
- Deribit does not serve US addresses, so `apps/web/vercel.json` runs the options route (`deribit`) and the ICICI routes (`futures`, `bars`, `history`) in Mumbai (`bom1`); everything else runs in Singapore (`sin1`) next to the database. A refusal is written to the runtime logs with the region. Requests share a per-process cache and rate budget. A blocked region or cooldown is shown explicitly. Depth is optional and limited to five nearby strikes on the selected expiry. The snapshot clock uses receipt time and the index timestamp where available.
- Breeze requires a current daily login and market-data access. Live ICICI quotes and account balances still need a check against a real logged-in session. Compare a liquid strike and its timestamp with the broker terminal first. Exchange holidays are excluded only when the source supplies no session.
- Press **Pause** when idle. The India options stream holds a server function open and reconnects about every five minutes. The last picture remains visible while paused.
