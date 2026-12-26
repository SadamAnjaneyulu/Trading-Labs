# ES opening breakouts and the two-day target

[Study plan](ES_META.md) · [Main replay](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51978609256) · [Exploratory rule audit](https://github.com/SadamAnjaneyulu/Trading-Labs/actions/runs/51978896420)

**Keep the setup in paper research.** More opportunities increased the number of passes across arbitrary start dates at a cost in losses. There was no demonstrated pass improvement on the original signal dates and no evidence for a 70–80% two-day success rate. All rates below are historical window counts. No real challenge was traded.

## Assumptions and selection

For a $50K account, take one position per day, target +$3,000, stop the attempt at a $1,000 daily loss, and trail $2,000 at day end. Inside two days the daily limit binds first. Assume no minimum days or consistency rule except in the audit. One MES earns $5 per point. Deduct $1.50 round trip plus one point for spread and slippage per MES. Treat ES minute bars as proxies for MES fills. An adverse opening gap through a stop fills at that open. A touched target fills at the target. If the opening print does not settle a same-minute tie, take the adverse move first. A protective stop rounds inward to the nearest tick within $850. Its zero observed breaches in several rows are an artifact of these fill assumptions and the loss buffer. An unresolved attempt may already have a substantial loss.

We used 371 validation sessions from January 2024 through June 2025 and 370 later sessions from July 1, 2025 through December 23, 2026. NQ matched every evaluation date. Fit on earlier history only and refit once before the later period. Overlapping windows can span missing or shortened sessions. Earlier research used the same dates, which limits confidence even after chronological separation. Signal features stop at the breakout close. Complete-day filtering still conditions the sample on data availability.

The benchmark opens in the outer third of the prior regular session range and waits for the first aligned one-minute close beyond the 09:30–09:45 ET range by noon. It requires a five-session average range at least as high as the sixty-session average and latest completed 15-minute volume at or above the twenty-session median for that time. Delay one extra minute, then hold up to 59 minutes. Broad removes the range and volume gates. NQ agreement means a move from 09:30 in the ES direction by the signal close.

## Outcomes on later dates

| Rule | One day, any start | Two days, any start | Two days, own signals | Two-day breaches, any | End down ≥$800, any | Mean, any two-day start |
|---|---:|---:|---:|---:|---:|---:|
| Benchmark, 20 MES | 10/370 | 19/369 | 11/47 | 43 | 42 | +$100 |
| Benchmark, 20 with protective stop | 9/370 | 18/369 | 11/47 | 0 | 45 | +$78 |
| Benchmark, 20 with NQ and protective stop | 9/370 | 18/369 | 11/43 | 0 | 41 | +$90 |
| Broad, 30 with protective stop | 26/370 | 46/369 | 34/193 | 0 | 190 | −$90 |
| Broad, MFE sizing with protective stop | 24/370 | 46/369 | 33/193 | 0 | 190 | −$83 |
| Broad, two-stage planner | 37/370 | 58/369 | 39/193 | 212 | 211 | −$74 |

A breach measures crossing a daily floor. Final net P&L also includes the prior day, so a breach can leave less than $800 of cumulative loss. The planner row is an exploratory result. Its 58 passes fell to 33 and its 212 breaches increased to 238 at double costs. Mean simulated account P&L is distinct from a trader's cash return after evaluation fees and payouts.

There were 346 policies under the primary range definition. Select on validation only. Paired changes versus 20 MES use 10,000 circular block resamples of 10 eligible sessions with Bonferroni 98.75% marginal intervals across four comparisons. Intervals describe variation conditional on training and policy selection, with no allowance for previous studies or market shifts.

| Selection objective | Validation passes | Later passes | Paired change in percentage points |
|---|---:|---:|---:|
| Any day, maximum passes | 43/370 | 46/369 | +7.32 [+2.17, +13.55] |
| Any day, validation breach rate ≤10% | Same policy | 46/369 | Same estimate |
| Same benchmark dates, maximum passes, 25 MES | 11/51 | 10/47 | −2.13 [−11.90, +6.52] |
| Same dates, validation breach rate ≤10%, broad NQ with MFE sizing | 10/51 | 9/47 | −4.26 [−16.50, +8.16] |

Both any-day selections chose broad MFE sizing. It gained 33 passes and lost six against the original benchmark. With double costs it passed 33/369 and averaged −$283. A matched broad 30 MES protective-stop comparison gained nine and lost nine against MFE sizing. ES-only sizing passed 45/369. There is little evidence that the model itself caused the gain.

## Why accuracy and challenge outcomes differ

At 20 MES, net P&L = 100 × (directional points − 1.30). Hitting the target requires +31.50 points on the tick grid. The daily loss barrier is −8.75 points, and the $850 stop rounds to −7.00 points or −$830 net. The benchmark averaged 16.62 points adverse and 22.62 favorable over the whole window. It had 33/47 positive time exits but only 10/47 reached the target first in one day. Doubling to 40 MES moved the hard breach to −3.75 points and cut two-day passes on these dates from 11 to eight. Banking $1,500 on day one cut passes to four. Only 14 of 47 dates had another benchmark signal next session.

For a strategy with one opportunity per day, the two-day pass probability equals the probability of a first-day pass plus the probability of surviving unfinished times the conditional chance of passing on day two. The second term depends on the remaining target and tomorrow's signal. The planner approximates this with earlier price paths, accounting for idle sessions. Maximizing passes alone assigns the same value to a large loss and a flat unresolved result.

On 193 broad evaluation signals the ES + NQ positive-exit classifier ranked below chance (AUC 0.429, Brier 0.269 versus 0.249 for a constant). Its 50% gate at 20 MES yielded 16 positive time exits in 22 accepted benchmark trades but just four two-day passes starting on those trades. The target-first classifier ranked better (AUC 0.696 versus ES-only 0.684), yet predicted 4.6% on average against 8.8% observed. A 25% gate accepted no benchmark trades. Requiring NQ to break its own range kept only five passes on the common 47 dates. Simply checking direction retained 11 and reduced hard breaches from 27 to 24 before adding the protective stop.

Median MAE and MFE forecasts missed by 9.11 and 9.45 points on average versus simple range-scaled errors of 9.33 and 9.64. At the 80th percentile, MAE coverage was 80.8% and MFE coverage 78.8%. MFE quantile loss improved from 4.27 to 3.98 while MAE loss worsened from 4.16 to 4.23. An 80th percentile move is exceeded roughly one time in five. It gives no guarantee the stop survives until then.

Using the actual 18:00–09:29 ET overnight range and the high-range gate without a volume gate, fixed 20 MES produced 11/78 one-day passes and 14/78 by day two. Adding NQ and the protective stop gave 15/67 by day two versus 6/66 in validation. Because the volume gate also differs, this comparison cannot isolate the anchor effect.

## Rule audit and paper protocol

The audit followed the first results. It selected maximum validation passes subject to a nonnegative mean under both costs and at most 15% of all starts ending down $800 or more at base costs. The rule picked 20 MES with NQ confirmation and a protective stop in all three scenarios. The 15% screen includes idle starts. Conditional loss frequency is much higher.

| Rule | One-day pass on signal | Two-day pass on signal | Two-day pass, any start | Double cost, any start |
|---|---:|---:|---:|---:|
| No consistency rule | 9/43 | 11/43 | 18/369 | 13/369 |
| Two days, 55% best day | 0/43 | 4/43 | 4/369 | 3/369 |
| Two days, 50% best day | 0/43 | 4/43 | 4/369 | 3/369 |

For two days summing to $3,000 the larger must contribute at least $1,500. At 50% the two days must match exactly. At 55% the range is $1,350–$1,650 at that total. The audit uses two equal rounded targets, one feasible policy. Only 12/43 signals had a second qualifying signal, an upper bound of 27.9% for this repeated-signal approach under either consistency test. A cap below 50% or a minimum of three days makes two days impossible. Check each current firm's actual rules, including micro limits, automation, news, trailing losses and consistency definitions.

On the unrestricted signal starts, 26/43 ended below zero and 24/43 lost at least $800. Doubling costs reduced 11 passes to eight. One extra losing tick reduced mean across all starts from +$90 to +$87. The simpler candidate deserves a forward paper comparison, with fixed rules and actual bid/ask fills. Record every eligible start, skipped signal, adverse excursion, realized slippage and account outcome. Compare to the same strategy without NQ on matched dates. Do not increase size based on this sample.

## Reproducing the tables

From the study branch, use the workflow log ZIPs from the two linked runs with these commands. The main JSON includes the validation choices and paired intervals. CSV fields common, all and signal refer to original benchmark days, all eligible starts and the policy's own accepted dates. In the audit, 100 represents the unrestricted scenario. All outputs are aggregates.

```sh
python services/engine/engine/es_meta_results.py main-logs.zip results
python services/engine/engine/es_rule_results.py audit-logs.zip results
```
