/** Turns a research ledger row back into the card the chat shows, from the stored numbers only. */
export function storedResult(run: { combinations: number; dataset: unknown; summary: unknown }): { tool: string; result: unknown } | null {
  const s = (run.summary ?? {}) as Record<string, unknown>;
  const d = (run.dataset ?? {}) as Record<string, unknown>;
  const backtest = (template: unknown) => ({
    tool: "run_backtest",
    result: { template, rows: s.rows, combinations: run.combinations, bars: d.bars ?? 0, first_session: d.from, last_session: d.to, execution: d.execution, trades: null },
  });
  switch (s.kind) {
    case "time_profile": return { tool: "time_of_day_profile", result: s };
    case "events": return { tool: "study_condition", result: s };
    case "validation": return { tool: "validate_strategy", result: s };
    case "checks": return { tool: "run_checks", result: s };
    case "series_stats": return { tool: "series_stats", result: s };
    case "relationship": return { tool: "compare_series", result: s };
    case "backtest": return Array.isArray(s.rows) && d.execution ? backtest(s.template) : null;
    case "code_grid": return s.in_sample ? { tool: "validate_strategy", result: s } : null;
    default: return null;
  }
}

/** What ties the numbers to the data they were computed from. */
export function proof(dataset: unknown): [string, string][] {
  const f = ((dataset ?? {}) as { fingerprint?: { data?: { rows?: number; first?: string; last?: string; sha256?: string }; result_sha256?: string; engine_commit?: string } }).fingerprint;
  if (!f) return [];
  const out: [string, string | undefined][] = [
    ["Data rows read", f.data?.rows?.toLocaleString("en-US")],
    ["First and last row", f.data?.first && `${f.data.first} to ${f.data.last}`],
    ["Data fingerprint (sha256)", f.data?.sha256],
    ["Result fingerprint (sha256)", f.result_sha256],
    ["Engine version", f.engine_commit],
  ];
  return out.filter((x): x is [string, string] => Boolean(x[1]));
}
