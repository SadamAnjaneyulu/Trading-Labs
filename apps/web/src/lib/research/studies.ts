/**
 * Studies run outside the site that showed prices of days an exam could use. Add one line in the same pull request as
 * the study's page in docs/. Only the days it really read count, and only prices of `series` itself. Pure.
 */
export type Study = { series: string; first: string; last: string; what: string; source: string };

export const STUDIES: Study[] = [
  { series: "nse/NIFTY", first: "2025-07-10", last: "2026-03-31", what: "Option straddle study", source: "docs/STRADDLE_STUDY.md" },
  { series: "nse/NIFTY", first: "2025-07-17", last: "2026-03-30", what: "Hedged straddle study", source: "docs/HEDGED_STRADDLE.md" },
  { series: "nse/NIFTY", first: "2025-07-10", last: "2026-03-31", what: "Open interest key levels study", source: "docs/KEY_LEVELS.md" },
  { series: "nse/NIFTY", first: "2025-07-10", last: "2026-12-22", what: "Retest of the site's forecasts", source: "docs/FORECAST_CHECK.md" },
  { series: "nse/INDIAVIX", first: "2025-07-10", last: "2026-12-22", what: "Retest of the site's forecasts", source: "docs/FORECAST_CHECK.md" },
  { series: "nse/NIFTY", first: "2025-07-10", last: "2026-12-22", what: "Overnight gap test", source: "docs/GAP_STUDY.md" },
  { series: "nse/INDIAVIX", first: "2025-07-10", last: "2026-12-22", what: "Overnight gap test", source: "docs/GAP_STUDY.md" },
  { series: "nse/NIFTY", first: "2025-07-10", last: "2026-12-22", what: "Fixed 15 minute ranges", source: "docs/BLOCKS15.md" },
  { series: "nse/INDIAVIX", first: "2025-07-10", last: "2026-12-22", what: "Fixed 15 minute ranges", source: "docs/BLOCKS15.md" },
  { series: "nse/NIFTY", first: "2024-11-18", last: "2024-12-31", what: "Put selling 12:30 to 13:30, call and put selling 15:15 to 15:30", source: "docs/PUT_WINDOW.md" },
  { series: "nse/NIFTY", first: "2025-01-01", last: "2026-12-24", what: "Read by the site's chat agent before it kept to held back days", source: "docs/WINDOWS_15M.md" },
  { series: "cme/ES", first: "2021-12-28", last: "2026-12-23", what: "Next 15 minutes on six markets", source: "docs/NEXT15_MARKETS.md" },
  { series: "cme/NQ", first: "2021-12-28", last: "2026-12-23", what: "Next 15 minutes on six markets", source: "docs/NEXT15_MARKETS.md" },
  { series: "binance-perp/BTCUSDT", first: "2022-01-01", last: "2026-12-23", what: "Next 15 minutes on six markets", source: "docs/NEXT15_MARKETS.md" },
  { series: "cme/ES", first: "2021-12-28", last: "2024-12-27", what: "Every 5 minute window bought and sold", source: "docs/US_5M_WINDOWS.md" },
  { series: "cme/NQ", first: "2021-12-28", last: "2024-12-27", what: "Every 5 minute window bought and sold", source: "docs/US_5M_WINDOWS.md" },
  { series: "nse/NIFTY", first: "2024-11-18", last: "2026-12-24", what: "Intraday bias picks tested on the held back days", source: "docs/BIAS_SWEEP.md" },
  { series: "nse/BANKNIFTY", first: "2024-11-18", last: "2026-12-24", what: "Intraday bias picks tested on the held back days", source: "docs/BIAS_SWEEP.md" },
  { series: "bse/SENSEX", first: "2024-11-18", last: "2026-12-24", what: "Intraday bias picks tested on the held back days", source: "docs/BIAS_SWEEP.md" },
  { series: "cme/ES", first: "2025-06-26", last: "2026-12-23", what: "Intraday bias picks tested on the held back days", source: "docs/BIAS_SWEEP.md" },
  { series: "cme/NQ", first: "2025-06-26", last: "2026-12-23", what: "Intraday bias picks tested on the held back days", source: "docs/BIAS_SWEEP.md" },
  { series: "nse/NIFTY", first: "2020-01-01", last: "2026-12-24", what: "Buying overnight with options and with futures", source: "docs/OVERNIGHT.md" },
  { series: "nse/NIFTY", first: "2020-01-01", last: "2026-12-24", what: "Triple EMA crossover on five index markets", source: "docs/TRIPLE_EMA.md" },
  { series: "nse/BANKNIFTY", first: "2020-01-01", last: "2026-12-24", what: "Triple EMA crossover on five index markets", source: "docs/TRIPLE_EMA.md" },
  { series: "bse/SENSEX", first: "2020-01-01", last: "2026-12-24", what: "Triple EMA crossover on five index markets", source: "docs/TRIPLE_EMA.md" },
  { series: "cme/ES", first: "2021-12-28", last: "2026-12-23", what: "Triple EMA crossover on five index markets", source: "docs/TRIPLE_EMA.md" },
  { series: "cme/NQ", first: "2021-12-28", last: "2026-12-23", what: "Triple EMA crossover on five index markets", source: "docs/TRIPLE_EMA.md" },
];
