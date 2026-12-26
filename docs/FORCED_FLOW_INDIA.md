# Forced flow study, India

Question: who has to trade, whatever the price, and can a trade built around that reason beat luck after costs?
Code: `services/engine/engine/forced_flow_india.py` (rules in its header), events from NSE Indices press releases
(`forced_flow_events.py`, frozen in `engine/data/forced_flow_events.json`), workflow **Forced flow study, India**.

The rules on this page were committed before any result was read. Results are added below them, never above.

## Who is forced to trade

| # | Who | Why they must trade | When | How big | Why it should last | In the lake |
|---|---|---|---|---|---|---|
| 1 | Index funds and ETFs on Nifty 50 and Nifty Next 50 | Must hold the new weights on the effective day; they trade at the close of the day before | Semi annual: data to 31 Jan and 31 Jul, about 4 weeks notice, effective last trading day of March and September (NSE Indices methodology and rebalancing calendar) | 45 funds with Rs 4.89 trn track Nifty 50 (Nifty 50 whitepaper, Jan 2026). BSE's entry in Sep 2026: about $695m, about 6 times its daily volume (Nuvama, via BusinessLine) | Rules are published; passive money keeps growing | Daily equity file from Jan 2019, press releases |
| 2 | Funds tracking MSCI India | Reviews take effect at the close of the last business day of Feb, May, Aug, Nov, announced at least 2 weeks ahead (MSCI GIMI methodology) | Same close each quarter | About $2bn of net passive buying for Nov 2026 (Nuvama, via Value Research) | Same | Nifty 1 minute from 2020, Sensex from 2023 |
| 3 | SIP investors and EPFO | Monthly debits on fixed dates; EPFO buys only Nifty 50 and Sensex ETFs | Early in the month (claimed by others; AMFI does not publish SIPs by date) | SIP Rs 31,965 cr in Nov 2026 (AMFI); EPFO ETF buying Rs 57,184 cr in FY 2023-24 (PIB) | Contracts run for years | Nifty futures daily from 2015, Sensex 1 minute from 2023 |
| 4 | Holders of in the money stock F&O near expiry | Delivery margin of 10%, 25%, 45%, 70% from four days before expiry (NSE Clearing NCL/CMPT/43262); brokers close positions | Last 4 sessions before monthly expiry | Not measured | Physical settlement is mandatory since Oct 2019 (SEBI) | No: stock F&O is not stored |
| 5 | Index option sellers on expiry day | Extra 2% ELM on short options expiring that day, no calendar spread offset on expiry day (SEBI, 1 Oct 2024) | Expiry morning | Not measured | Rule in force | Only from 20 Nov 2024, which is held back |
| 6 | Hedgers of expiring index contracts | Settlement is the 15:00 to 15:30 VWAP of the index stocks from 7 Dec 2026 (SEBI, 15 Oct 2026); the rule changed three times in 2026 | Expiry afternoon | Not measured | Too new to test | History follows older rules |
| 7 | Holders of index futures at expiry | Must roll or settle | Last week of the month | Not measured | Structural | Yes, but four legs of cost eat a small edge |
| 8 | Anchor investors in IPOs | Lock in ends on 50% after 30 days and 50% after 90 days from allotment (SEBI ICDR, from Apr 2022) | Known from the allotment date | Large against a new stock's float | Rule fixed | Listing dates yes, allotment dates no |

Items 9 to 12 (foreign ownership caps, F&O ban at 95% of the market wide limit, the closing auction from Aug 2026,
year end tax selling) are rarer, discretionary, or have no history; they are not ranked.

## Ranking

By size, whether the lake has the data, and how lasting the rule is: 1, 2 and 3 are tested now. 4 and 8 come
next and each needs a new download (stock F&O files; IPO allotment dates). 5 and 6 cannot be tested on built on days.
Already tested in other studies and not redone: option writers' open interest (PR 156, 0 of 28 passed) and FII, DII
and client positions (PR 157, no pass).

## The tests (16 tries, one Holm correction over all)

| Try | Reason | Rule |
|---|---|---|
| F1 R1, 4 groups | Index funds must buy what joins and sell what leaves | From the close of the first session after the announcement to the close of the last session before the effective date, with the passive trade; stock minus NIFTYBEES |
| F1 R2, 4 groups | The price pushed by that close may give back | From that close to 5 sessions later, against the passive trade |
| F2 M1, NIFTYFUT and Sensex | Month turn flows | Long the last session of the month and the first three of the next |
| F2 M2, NIFTYFUT and Sensex | The public "SIP day" claim | Long one session on the first session on or after the 1st, 5th, 10th and 15th |
| F3 C1 and C2, Nifty and Sensex | Funds trade at the close on MSCI and Nifty review days; the push may revert | At the close, against the move from 15:00; exit at 09:20 next day (C1) or the next close (C2) |

Groups in F1 go by the net sign of the passive trade: a stock that leaves Nifty 50 for Nifty Next 50 is a sale,
because far more money tracks Nifty 50. Only scheduled reviews are used: February 2020 is left out because its date
was moved after the announcement, and ad hoc changes (such as HDFC's merger in July 2023) are left out.

Costs: shares 0.111% a fill (published delivery charges) plus 0.05% slippage (an assumption) and 0.03% a fill for the
index leg; index trades 0.03% a fill plus 2 ticks. Charges are 2026 rates applied to every year.

Chance: F1 against 2000 placebo draws (same stocks, same window lengths, random dates at least 30 sessions from any
review); F2 against 2000 circular shifts of the month calendar; F3 against 5000 random sets of other days.
A try passes only with Holm p below 0.05, a mean net return a trade above 0, and a positive mean in both halves.

Days: everything before 18 Nov 2024. Days from then on are held back and not read.

What this cannot show: F1 shorts need stock futures or borrowing; Sensex runs use the index, not BSE futures, and
start in 2023; MSCI days are taken as the last NSE session of those months; no intraday fill timing is modelled for F1.

## Data found before the study ran (Actions run 51954290259, coverage only)

- 13 releases read; 12 used (Feb 2020 left out as above). The Aug 2021 release is a scanned image: its dates come
  from its text, its Nifty Next 50 lists from Business Standard and Zee Business (24 and 25 Aug 2021).
- The daily equity file starts in Oct 2019 (62 NIFTYBEES sessions in 2019), so the Feb and Aug 2019 reviews have no
  prices and drop out. Nifty futures: 2,445 sessions, 2 Jan 2015 to 14 Nov 2024. Nifty 1 minute: 1,205 full sessions
  from 1 Jan 2020. Sensex 1 minute: 535 full sessions from 1 Sep 2022.
- 135 stock events on the list (Nifty 50: 10 in, 10 out; Nifty Next 50: 59 in, 56 out), before the 2019 drop.

## Results (Actions run 51954871950, 26 Dec 2026)

**0 of 16 tries pass.** Same code and seed as run 51954511458, which printed the same table and then failed on its
JSON line; placebo p values move by about 0.01 between the two because a set's order feeds the draws.

| Try | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day | p | Holm p |
|---|---|---|---|---|---|---|---|---|---|
| F1 R1 N50_in | 8 | 37.5% | 0.69 | -0.08 | -4.0% | 12.5% | 0.008 | 0.8306 | 1.0000 |
| F1 R1 N50_out | 8 | 37.5% | 1.19 | 0.05 | -0.7% | 15.7% | 0.008 | 0.3063 | 1.0000 |
| F1 R1 NN50_in | 50 | 52.0% | 1.69 | 0.55 | 23.0% | 9.7% | 0.047 | 0.7491 | 1.0000 |
| F1 R1 NN50_out | 48 | 45.8% | 0.89 | -0.04 | -3.2% | 12.6% | 0.045 | 0.0650 | 0.9435 |
| F1 R2 N50_in | 8 | 62.5% | 2.26 | 0.31 | 6.7% | 7.6% | 0.008 | 0.0600 | 0.9435 |
| F1 R2 N50_out | 8 | 87.5% | 10.18 | 0.99 | 22.0% | 3.8% | 0.008 | 0.0925 | 1.0000 |
| F1 R2 NN50_in | 51 | 54.9% | 0.94 | -0.09 | -2.4% | 9.3% | 0.048 | 0.1589 | 1.0000 |
| F1 R2 NN50_out | 48 | 58.3% | 2.81 | 1.23 | 25.0% | 3.5% | 0.045 | 0.0970 | 1.0000 |
| F2 M1 NIFTYFUT | 118 | 57.6% | 1.43 | 0.44 | 37.9% | 22.0% | 0.048 | 0.0590 | 0.9435 |
| F2 M2 NIFTYFUT | 475 | 51.2% | 1.08 | 0.16 | 10.1% | 31.1% | 0.194 | 0.0940 | 1.0000 |
| F2 M1 SENSEX index | 26 | 69.2% | 1.87 | 0.74 | 11.4% | 11.0% | 0.049 | 0.1289 | 1.0000 |
| F2 M2 SENSEX index | 107 | 57.9% | 1.36 | 0.78 | 9.1% | 4.7% | 0.200 | 0.0850 | 1.0000 |
| F3 C1 NIFTY | 29 | 41.4% | 0.63 | -0.42 | -4.6% | 6.5% | 0.024 | 0.7852 | 1.0000 |
| F3 C2 NIFTY | 29 | 41.4% | 0.84 | -0.17 | -2.7% | 9.9% | 0.024 | 0.4731 | 1.0000 |
| F3 C1 SENSEX | 12 | 25.0% | 0.12 | -1.17 | -5.0% | 5.4% | 0.022 | 0.9986 | 1.0000 |
| F3 C2 SENSEX | 12 | 25.0% | 0.46 | -0.66 | -4.5% | 7.3% | 0.022 | 0.9350 | 1.0000 |

Sharpe is the book's daily Sharpe over the whole span, flat days included. F1 books share each review's capital
equally among its trades. 41 stock events dropped: the 2019 reviews (no prices yet) and one BEL window with a bonus
issue (a move over 35%, which shows that `prev_close` in this file is not always adjusted).

What the numbers say:

- **Riding the index funds into the change (F1 R1) does not pay.** Nifty 50 joiners lost 0.9% a trade net against
  NIFTYBEES while the same stocks at random dates gained 5.0%: the move comes before the announcement, as the list
  can be worked out from free float values. Nifty Next 50 joiners made 2.2% a trade, but their random windows made
  4.3%: that is momentum in the stocks, not the flow.
- **Fading the close after the funds trade (F1 R2) is the closest to a lead, and it is not proven.** Buying the stocks
  the funds sold made 3.7% a trade on Nifty 50 exits (7 of 8 won, 6 reviews, review t 2.5) and 2.3% on Nifty Next 50
  exits (48 trades, 10 reviews, review t 2.5), positive in both halves. Placebo p was 0.09 and 0.10, Holm p 1.0. This
  was one of 16 tries; picking it now is selection.
- **Month turn (F2) is weak.** Nifty futures, last session plus first three: 0.30% a trade net, p 0.059, first half
  negative. The SIP day claim: 0.03% a trade net on Nifty futures. Sensex has only 26 months.
- **Rebalance closes (F3) do not revert.** Fading the last half hour on MSCI and Nifty review days lost money on both
  indices; the push on those closes carried into the next day slightly more often than on other days.

What was not tested: physical settlement unwinds in stock F&O (no stock F&O stored), anchor lock in ends (no allotment
dates), expiry day margin and settlement rules (only on held back days or too new).

## Held back exam (asked for by the owner on 26 Dec 2026, one try)

Fixed before any held back day was read. The rule is the lead from the built on days, unchanged:

- Stocks: Nifty 50 exits, plus Nifty Next 50 exits that did not move into Nifty 50, pooled
  (`engine/data/forced_flow_exam_events.json`: the reviews effective 28 Mar 2025, 30 Sep 2025, 30 Mar 2026 and
  30 Sep 2026; 24 stocks).
- Trade: buy at the close of the last session before the effective date, sell 5 sessions later; stock minus NIFTYBEES;
  the same costs.
- Chance: 2000 placebo draws with the same stocks and length, at random dates in the held back period at least 30
  sessions from any of the four reviews.
- Pass: placebo p below 0.05 and mean net return a trade above 0. One try, so no Holm step.
- Note: from 3 Aug 2026 F&O stocks close by an auction, so the Sep 2026 review closes under a new mechanism.

### Exam result (Actions run 51955973032, 26 Dec 2026)

**Passed, thinly.** Held back days 18 Nov 2024 to 24 Dec 2026, 24 stocks, none dropped. The parsed press releases
matched the fixed list for every exit.

| Try | Trades | Win rate | Profit factor | Sharpe | Return | Max drawdown | Trades a day | p |
|---|---|---|---|---|---|---|---|---|
| EXAM R2 OUT | 24 | 62.5% | 2.46 | 0.57 | 3.4% | 2.7% | 0.064 | 0.033 |

- Mean net return 0.89% a trade against NIFTYBEES; the placebo mean was minus 0.60%.
- By review: Mar 2025 plus 2.4% (7 stocks), Sep 2025 plus 0.4% (5), Mar 2026 minus 0.7% (6), Sep 2026 plus 1.1% (6).
  With only 4 reviews, the review level t is 1.29, which on its own would not pass.
- The edge is smaller than on the built on days (2.3% to 3.7% a trade), as expected after picking the best of 16.
- The held back days are now spent for this rule: any change to it needs new reviews (next: March 2027).

Status: a paper trading candidate, not a deployable strategy.
