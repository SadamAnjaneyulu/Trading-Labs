# US forced flows: who has to trade, and what it is worth

## The answer

I tested 5 reasons for forced trading in US markets, 35 versions in all, on built on days only. **None clears the luck bar for 35 tries.** One reason shows the footprint its mechanism predicts: month end 60/40 rebalancing on MES. It is a candidate for the held back exam, not a strategy yet.

**Held back exam, run once on your yes (26 Dec):** all 3 month end versions on MES kept a profit on 1 Jul 2025 to 30 Nov 2026, but on 7 to 17 trades, so none is proven. The next evidence has to come from forward paper trades.

- **Month end rebalancing (H2), MES:** when stocks lagged bonds into the last week, the last 4 days rose 99.6 bps on average (106 months); when stocks led, they fell 9.7 bps (168 months). Every month version: 274 trades, PF 1.66, net 36 bps a trade. Most of it sits in months where stocks fell, so a plain month end reversal explains much of it.
- **Close hedging (H1):** the famous last half hour momentum from leveraged ETFs and option dealers did not show up in ES or NQ futures from Jan 2022 to Jun 2025. The best looking version (MNQ, 15:00 entry) made nearly all its money in the first half of the days: 12.5 bps a trade, then 0.6.
- **Turn of month cash (H3):** the shape is there (4 day windows ending T-6 to T-4 lose 11 to 18 bps, windows ending T-1 to T+4 gain 22 to 34 bps on MES), but the edge over a plain long is about 10 bps, and the settlement timing the mechanism predicts failed.
- **Trend rules (H4) and option expiry week (H5):** add nothing over simply holding long.

## Who is forced to trade, and why (ranked)

| Rank | Who must trade | Why they have no choice | When | Size, as sources put it | Source | Desk data | Tested |
|---|---|---|---|---|---|---|---|
| 1 | Balanced and pension funds on a calendar | Mandates put weights back to target on the last business day | Last week of each month | Trillions rebalanced; 1 sd of signal moves next day equities 17 bps | Harvey, Mazzoleni, Melone, NBER w33554 (2025, rev. 2026) | Yes (SPY, IEF daily) | H2 |
| 2 | Leveraged ETFs and short gamma option dealers | Daily reset ETFs must buy after up days and sell after down days; short gamma dealers hedge the same way | Last 30 to 60 minutes | LETF flow was 16.8% of close volume on a 1% day (2009 estimate quoted in Baltussen et al.) | Baltussen, Da, Lammers, Martens, JFE 2021; Barbon, Beckmeyer, Buraschi, Moerke 2021; Gao, Han, Li, Zhou, JFE 2018 | Yes (ES, NQ 1 minute, 2022 to 2025) | H1 |
| 3 | Pension funds paying members, mutual funds meeting redemptions | Cash is due on T and T+1, so they sell by the last day that settles in time, then reinvest | T-8 to T+3 around month end | 1 sd of net selling adds 0.32 to 0.67 pp to T-3 to T-1 returns | Etula, Rinne, Suominen, Vaittinen, RFS 2020; McConnell and Xu, FAJ 2008 | Yes (daily) | H3 |
| 4 | Trend following CTAs | Fixed rules map past returns to positions | Month ends and signal changes | CTA returns are explained by simple trend rules | Hurst, Ooi, Pedersen; Moskowitz, Ooi, Pedersen, JFE 2012 | Yes (daily) | H4 |
| 5 | Option market makers near monthly expiry | Call delta exposure falls over expiry week | Third Friday week | S&P 100 Sharpe 1.29 in expiry weeks, 1988 to 2010 | Stivers and Sun, JBF 2013 | Yes (daily) | H5 |
| 6 | Volatility targeting funds | Exposure is cut when realized volatility rises | Days after a volatility jump | One sell estimate: 45 to 57 billion USD a day in Aug 2015 (Barclays, quoted by the SOA) | Harvey et al., JPM 2018; ECB FSR box 2020 | Partly | No: timing spread over days, no fund size data |
| 7 | Index funds at S&P 500 changes | Must hold the index on the effective date | Announcement to effective date | Addition return fell from 7.4% (1990s) to under 1% | Greenwood et al., JF 2025; Patel and Welch 2017 | No (stock level) | No: effect mostly gone, needs stock data |
| 8 | Index funds at Russell reconstitution | Same, once a year in June | Late June | Large close volume | EFMA 2007 study of Russell 3000 changes: effect weaker in recent years | No (RTY not stored) | No |
| 9 | Commodity index funds rolling | Index rules fix the roll days (5th to 9th business day) | Monthly | Spread pressure documented | Mou (CFTC paper, 2011) | No (front contract only, no spreads) | No |
| 10 | Benchmarked gold buyers at the LBMA price | Funds and banks trade at the 15:00 London auction | Daily | Volume and volatility jump at the auction start | Caminschi and Heaney, JFM 2014 | No (no gold minutes) | No |
| 11 | Insurers and index funds buying Treasuries at month end | Bond index duration extends at month end | Last days of month | Long Treasury Sharpe about 1 in last days | Hartley and Schwarz 2019 | No (bonds not in your 5) | No |
| 12 | Firms in buyback blackout, tax loss sellers | Blackout before earnings; December loss harvesting | Earnings season; December | No primary index level source found | None checked | No | No |

Durability. 1 and 3 rest on mandates and payment calendars that do not change easily, though both are widely published now. 2 rests on LETF assets and dealer positioning, which shift year to year. 7 and 8 show what happens to a known flow once traders front run it: the edge moves earlier and shrinks.

## Rules, fixed before the test

All rules are in services/engine/engine/us_forced_flows.py, committed before the first run (commit db86c33). One micro contract a trade. Costs are the desk's published costs: MES and MNQ 1.88 USD round trip plus 0.5 point slippage a fill, MGC 2.58 USD plus 0.2 point. Capital is one contract's value, so returns are the move without leverage.

- **H1 close hedging (MES, MNQ, 1 minute bars, 09:30 to 16:00 New York).** Signal: move from the previous 16:00 price to the entry time. Enter at 15:00 or 15:30 on the side of the move, only when the move is at least 0, 0.5 or 1 times the 20 day sd of daily returns. Exit at 16:00. No stop, no target. 12 versions.
- **H2 month end rebalancing (MES, MNQ).** At the close of T-4 (T = last trading day), compute the stock weight drift of a 60/40 SPY and IEF portfolio since last month end. Trade against it to the close of T. Every month, or only when the drift is at least the median of earlier months. 4 versions.
- **H3 turn of month (MES, MNQ, MGC as placebo).** a: long close T-1 to close T+3. b: long over the days after the last sale that settles by T (T+3 rule to Sep 2017, T+2 to May 2024, T+1 after). c: b, only after a falling week. 8 versions.
- **H4 trend rules (MES, MNQ, MGC).** At each month end, take the side of the last 1, 3 or 12 months' excess return, hold one month. 9 versions.
- **H5 option expiry week (MES, MNQ).** Long from the close before the third Friday week to the third Friday close. 2 versions.

Bar size changes no trade here: H1 trades at fixed clock times on 1 minute bars, and H2 to H5 trade at daily closes. Timeframes past these were not run, as they would repeat the same trades.

## Data and held back days

| Instrument | Data | Built on days used | Held back, never read |
|---|---|---|---|
| MES (ES) | Lake 1 minute ES (H1); SPY daily total return minus bills (H2 to H5) | 28 Jan 2022 to 30 Jun 2025 (H1, 826 days); 29 Jan 1993 to 30 Jun 2025 (daily) | 1 Jul 2025 on |
| MNQ (NQ) | Lake 1 minute NQ; QQQ daily | Same as ES; daily from 10 Mar 1999 | 1 Jul 2025 on |
| MGC (GC) | GLD daily only (no gold minutes stored) | 18 Nov 2004 to 5 May 2020 | The newest 30%: 6 May 2020 on |

The 1 Jul 2025 split is the desk's existing lock for ES and NQ. Those held back days were opened once on 25 Dec by another study for a different question, so they are unseen for these rules but not pristine. Futures P&L is approximated by ETF total return minus the 13 week bill rate.

## Results, every version (built on days)

Metrics are after costs. Sharpe uses every weekday in the window, flat days included, which is why rare calendar trades show low Sharpe.

| Version | Total trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades per day |
|---|---|---|---|---|---|---|---|
| H1 close hedging, MES, entry 15:00, move at least 0.0 sd | 825 | 50.5% | 0.99 | -0.03 | -0.6% | 12.4% | 0.925 |
| H1 close hedging, MES, entry 15:00, move at least 0.5 sd | 475 | 51.2% | 1.05 | 0.20 | 3.6% | 9.9% | 0.533 |
| H1 close hedging, MES, entry 15:00, move at least 1.0 sd | 282 | 50.7% | 1.10 | 0.28 | 3.8% | 7.7% | 0.316 |
| H1 close hedging, MES, entry 15:30, move at least 0.0 sd | 823 | 43.7% | 0.73 | -1.62 | -26.6% | 29.8% | 0.923 |
| H1 close hedging, MES, entry 15:30, move at least 0.5 sd | 504 | 44.6% | 0.77 | -1.05 | -13.5% | 17.9% | 0.565 |
| H1 close hedging, MES, entry 15:30, move at least 1.0 sd | 306 | 45.4% | 0.83 | -0.57 | -5.8% | 10.6% | 0.343 |
| H1 close hedging, MNQ, entry 15:00, move at least 0.0 sd | 826 | 52.5% | 1.11 | 0.53 | 14.0% | 10.2% | 0.926 |
| H1 close hedging, MNQ, entry 15:00, move at least 0.5 sd | 511 | 57.5% | 1.35 | 1.16 | 26.0% | 6.6% | 0.573 |
| H1 close hedging, MNQ, entry 15:00, move at least 1.0 sd | 309 | 57.3% | 1.38 | 0.96 | 18.1% | 9.3% | 0.346 |
| H1 close hedging, MNQ, entry 15:30, move at least 0.0 sd | 826 | 46.0% | 0.81 | -1.08 | -21.3% | 27.9% | 0.926 |
| H1 close hedging, MNQ, entry 15:30, move at least 0.5 sd | 537 | 47.5% | 0.86 | -0.64 | -10.6% | 19.6% | 0.602 |
| H1 close hedging, MNQ, entry 15:30, move at least 1.0 sd | 328 | 46.0% | 0.93 | -0.24 | -2.9% | 11.1% | 0.368 |
| H2 MES, month end rebalancing, every month | 274 | 55.5% | 1.66 | 0.46 | 99.6% | 8.3% | 0.032 |
| H2 MES, month end rebalancing, bigger half of signals | 121 | 58.7% | 2.26 | 0.46 | 82.3% | 4.6% | 0.014 |
| H2 MNQ, month end rebalancing, every month | 274 | 51.8% | 1.37 | 0.35 | 80.6% | 10.0% | 0.040 |
| H2 MNQ, month end rebalancing, bigger half of signals | 121 | 52.9% | 1.68 | 0.38 | 66.7% | 7.9% | 0.018 |
| H3 MES, turn of month, close T-1 to close T+3 | 388 | 55.2% | 1.22 | 0.26 | 63.5% | 13.7% | 0.046 |
| H3 MES, turn of month, reversal days after last settling sale | 388 | 54.6% | 1.31 | 0.29 | 64.1% | 24.0% | 0.046 |
| H3 MES, turn of month, reversal days, only after a falling week | 186 | 61.3% | 1.98 | 0.50 | 89.1% | 15.1% | 0.022 |
| H3 MNQ, turn of month, close T-1 to close T+3 | 314 | 53.5% | 1.26 | 0.29 | 88.6% | 26.1% | 0.046 |
| H3 MNQ, turn of month, reversal days after last settling sale | 314 | 57.6% | 1.12 | 0.12 | 31.6% | 66.8% | 0.046 |
| H3 MNQ, turn of month, reversal days, only after a falling week | 141 | 58.2% | 1.38 | 0.25 | 50.2% | 39.6% | 0.021 |
| H3 MGC, turn of month, close T-1 to close T+3 | 185 | 53.0% | 1.15 | 0.19 | 23.5% | 33.7% | 0.046 |
| H3 MGC, turn of month, reversal days after last settling sale | 185 | 50.8% | 1.02 | 0.03 | 2.2% | 20.9% | 0.046 |
| H4 MES, trend rule, 1 month lookback | 386 | 53.1% | 0.95 | -0.06 | -31.9% | 51.1% | 0.046 |
| H4 MES, trend rule, 3 month lookback | 384 | 54.9% | 1.18 | 0.22 | 109.8% | 36.1% | 0.045 |
| H4 MES, trend rule, 12 month lookback | 375 | 59.7% | 1.39 | 0.43 | 210.9% | 23.8% | 0.044 |
| H4 MNQ, trend rule, 1 month lookback | 312 | 52.2% | 1.01 | 0.02 | 10.4% | 58.9% | 0.045 |
| H4 MNQ, trend rule, 3 month lookback | 310 | 56.5% | 1.31 | 0.34 | 214.8% | 36.0% | 0.045 |
| H4 MNQ, trend rule, 12 month lookback | 301 | 54.2% | 1.23 | 0.26 | 154.8% | 72.0% | 0.044 |
| H4 MGC, trend rule, 1 month lookback | 183 | 45.4% | 0.92 | -0.11 | -30.5% | 53.9% | 0.045 |
| H4 MGC, trend rule, 3 month lookback | 181 | 43.1% | 0.96 | -0.06 | -15.0% | 57.4% | 0.045 |
| H4 MGC, trend rule, 12 month lookback | 172 | 52.3% | 1.19 | 0.22 | 60.1% | 26.7% | 0.043 |
| H5 MES, option expiry week | 388 | 54.4% | 1.14 | 0.16 | 43.1% | 21.7% | 0.046 |
| H5 MNQ, option expiry week | 315 | 53.7% | 1.09 | 0.11 | 32.7% | 26.5% | 0.046 |

### Best performers, and why none is proven

| Version | Net per trade | Chance of luck after 35 tries | Both halves of the days | Verdict |
|---|---|---|---|---|
| H2 MES, bigger half of signals | 68 bps | 0.19 | 105 and 47 bps, falling | Candidate for the held back exam |
| H2 MES, every month | 36 bps | 0.32 | 68 and 21 bps, falling | Candidate for the held back exam |
| H3 MES, reversal days after a falling week | 48 bps | 0.44 | 38 and 77 bps | Same months as H2 mostly, not a second edge |
| H1 MNQ, 15:00 entry, move at least 0.5 sd | 5.3 bps | 1.00 | 12.5 and 0.6 bps gross | Prettiest backtest here, and fake by its own checks |
| H4 MES, 12 month trend | 56 bps a month | 0.65 | 81 and 49 bps | Below always long (72 bps a month) |

### Held back exam (1 Jul 2025 to 30 Nov 2026)

Run once on your yes (Actions run 51955998417). The pass rule was committed before the run (e3ed7e4): a version holds if its mean net return per trade is above zero and its profit factor above 1, and is proven only if its one sided p is also below 0.05 / 3. Same rules and costs as the built on days. December 2026 is not complete, so it is left out.

| Version | Total trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades per day |
|---|---|---|---|---|---|---|---|
| H2 MES, month end rebalancing, every month | 17 | 52.9% | 1.59 | 0.12 | 3.9% | 3.0% | 0.002 |
| H2 MES, month end rebalancing, bigger half of signals | 8 | 75.0% | 4.29 | 0.24 | 6.7% | 1.9% | 0.001 |
| H3 MES, reversal days, only after a falling week | 7 | 57.1% | 5.01 | 0.24 | 4.0% | 0.6% | 0.001 |

| Version | Net per trade, built on | Net per trade, held back | One sided p | Verdict |
|---|---|---|---|---|
| H2 MES, every month | 36 bps | 23 bps | 0.22 | Held, weaker |
| H2 MES, bigger half | 68 bps | 83 bps | 0.039 | Held, not proven |
| H3 MES, after a falling week | 48 bps | 58 bps | 0.004 | Held; passes the written bar, but see below |

The H3 p of 0.004 uses the normal approximation the rule named. With only 7 trades, a Student t with 6 degrees of freedom gives about 0.02, just over the 0.0167 bar, so I don't count it as proven. These days are now used for these 3 versions. Any change to the rules would need new data, and these days count as contaminated for it.

## Mechanism checks

**H1 close hedging.** At 15:30 the last half hour moved 0.2 bps (MES) and minus 0.5 bps (MNQ) in the day's direction, gross. Bigger moves should mean bigger hedging, but the top third of moves beat the bottom third by only 1.4 to 1.5 bps. By year (MES, 15:30): 3.5, 1.1, minus 2.4, minus 2.8 bps for 2022 to 2025. The next day did reverse, as the papers predict: MES fell 8 bps from 16:00 to the next 15:30 after up closes (t minus 2.4), not enough to pass 35 tries. Mechanism not supported in this period.

**H2 rebalancing.** Last week returns (MES), split by the month's stock move and the rebalancing signal:

| Month so far | Stocks overweight (funds sell) | Stocks underweight (funds buy) |
|---|---|---|
| Stocks up | minus 8.9 bps (158 months) | 8.2 bps (19 months) |
| Stocks down | minus 22.4 bps (10 months) | 119.5 bps (87 months) |

The signal and a plain "stocks fell this month" move together. When they disagree, months are few (10 and 19). On MNQ, underweight months with stocks up still gained 78.5 bps (30 months, chance of luck 0.027 alone, 0.95 after 35 tries). So the bond leg may add something, but this data can't separate rebalancing from month end reversal. Harvey and coauthors control for reversal and still find it; their sample (1997 to 2023) overlaps these built on days, so this is a replication, not new evidence.

**H3 cash cycle.** Average 4 day MES return by the day the window ends, against T: T-10 30 bps, T-6 minus 11, T-5 minus 18, T-4 minus 16, T-1 29, T+1 29, T+4 34. That is the selling then buying shape Etula and coauthors describe. But the mechanism also predicts the window moves later when settlement got faster (T+2 from Sep 2017, T+1 from May 2024). It did not: since Sep 2017 the fixed T-4 entry made 33 bps and the settlement aware entry 20 bps on MES (93 months each). Gold, the placebo, showed 19 bps over T-1 to T+3, not significant, about its normal drift.

**H4 and H5.** Holding MES long every month made 72 bps a month; the 12 month trend rule made 65 gross. Expiry weeks gained 19.7 bps against 15.7 for all weeks, and fourth Friday weeks did not underperform (13.2 bps).

## What could be fake

- **Luck.** No version passes 35 tries. The deflated Sharpe of every daily version is near 0 against the best of 35 tries. Earlier desk tries on ES and NQ are not counted, so the true bar is higher still.
- **Selection.** H2 and H3c pick mostly the same months. They are one idea, not two.
- **Concentration.** On H2 MES every month, the best 5 of 274 trades give 48% of net profit and the best 10 give 73%.
- **Decay.** H2's per trade gain falls by two thirds from the first to the second half of the days. H1 fades to a loss by 2025.
- **Data.** Daily results use ETF total returns minus bills, not traded futures prices. Gold has no minute data, so the gold fix reason could not be tested.

## Research ledger

| Step | What | Data | Tries | Result |
|---|---|---|---|---|
| 1 | Rules for H1 to H5 written and committed (db86c33) | none read | 35 | |
| 2 | Run 1 (Actions run 51954097900) | built on days | | H1 bug found: a holiday session reset the 20 day sd, dropping half the days (399 of about 826). Daily results seen. |
| 3 | Fix the reset only, no rule change; add checks: the 2 by 2 split for H2 and always long for H4 (added after seeing run 1, so they are labelled) | built on days | 0 new | Run 2 (51954542401): the results above |
| 4 | Held back exam of 3 versions | 1 Jul 2025 to 30 Nov 2026 | 0 new | Run once on your yes (51955998417): all 3 held on 7 to 17 trades, none proven |

## What remains unknown, and what to test next

- **Held back exam:** done on 26 Dec, all 3 held. The next evidence is forward: one MES paper trade a month under the fixed rules.
- **Separating rebalancing from reversal:** needs Treasury futures (ZN) daily and the 2 by 2 split on more years.
- **Dealer gamma sign:** close hedging should return when dealers are short gamma. That needs option open interest history, which the desk does not have for US indices.
- **Untestable reasons:** gold fix (needs gold minutes), Russell reconstitution (needs RTY), commodity roll (needs spread prices).

Code: services/engine/engine/us_forced_flows.py on branch study/us-forced-flows (draft PR, not merged).
