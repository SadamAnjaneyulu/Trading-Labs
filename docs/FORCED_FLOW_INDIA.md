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

## Results

Not run yet.
