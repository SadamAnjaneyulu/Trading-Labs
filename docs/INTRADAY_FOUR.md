# Four markets, intraday hypotheses

Fixed before the first data run. Read only one-minute OHLC for NQ_RAW, ES_RAW, NIFTY and BANKNIFTY from the configured lake. Exchange regular sessions only, 09:30–16:00 New York and 09:15–15:30 India. Exclude sessions with missing, duplicated or invalid minutes. Discard the partial hour at the end of each day. Use no overnight returns.

US development through June 2025, evaluation from July 2025 through December 23, 2026. India development from January 2020 through November 14, 2024, evaluation July 10, 2025 through December 23, 2026. Omit the reserved gap. Later samples have previously been studied for other questions.

1. For every complete 1, 5, 15 and 60 minute candle, compare direction (+1/0/−1) and open-to-close point gain with that day's average across same-duration candles. Use a two-sided test. Report raw green, red and flat counts.
2. Compare third five-minute candle green probability conditional on green versus red first candle. Third-candle flats count as non-green. Report unconditional frequency too.
3. On the first minute close strictly through the high or low of the previous fixed 15-minute block, enter the next minute's open, exit at the end of the breakout block. Skip last-minute triggers. Compare continuation and reversal for all days and by weekday.
4. Estimate 90th percentiles by clock slot on development days for each side's extreme excursion from the 15-minute open, and for the larger of the two. Freeze and count subsequent breaches in the evaluation sample. Also show the largest historical excursions. These are descriptive bounds.
5. Ten additional 15-minute triggers from four_markets.extras. Enter at the next block open and exit at that block's close. Compare both orientations for each. No optimization.

Use two-sided t approximations with calendar week clustered standard errors (at least 30 active weeks). Apply Holm at 5% across all four markets within each sample, jointly over both clock measures, conditional candle differences, and gross and both net orientations of the six break and ten additional rules. Count a finding only if it clears both periods with the same sign. For trading require positive net in both periods. Costs in points from next15_markets.py are 1.26 NQ, 1.10 ES, 15.4 Nifty and 38.3 Bank Nifty. Indian indices are proxies. No assumptions about order book fills or option premiums. All output is aggregated.
