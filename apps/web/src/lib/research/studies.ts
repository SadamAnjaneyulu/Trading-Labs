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
];
