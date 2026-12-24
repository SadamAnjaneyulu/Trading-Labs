/**
 * The only way computed numbers reach a strategy: copied from a stored run or an imported trade list,
 * with a note of where each one came from. Pure.
 */
import type { DeskMetrics, Validation } from "@/lib/constants";

type Seven = {
  total_trades: number; win_rate: number | null; profit_factor: number | null; profit_factor_infinite?: boolean;
  sharpe: number | null; return_pct: number | null; max_drawdown_pct: number | null; trades_per_day: number | null;
};
type Row = { params: Record<string, unknown>; metrics?: Seven; in_sample?: Seven; dsr?: number | null };
type Summary = {
  kind?: string; rows?: Row[]; score?: { all?: Seven; in_sample?: Seven } | null; pbo?: { pbo?: number } | null; walk_forward?: { efficiency?: { wfe: number | null } | null } | null;
  deflated_sharpe?: { n_trials?: number }; oos_looks_before?: number;
  /** On a tested idea and on every later run that carried it on. */
  idea?: unknown; seen_before?: number; exam?: { source: string }; report?: { metrics: Seven; dsr: number | null; pbo: number | null; n_trials: number };
  steps?: { key: string; status: string; checks: { name: string; value: number | null }[] }[];
};

/** The out of sample gate from step 6. Seen days stay seen, pass or fail. Only a final exam on days nobody had seen fills it. */
function examEvidence(s: Summary): "" | "untouched" | "contaminated" | "fail" {
  const status = s.steps?.at(-1)?.status;
  if (s.seen_before || status === "contaminated" || s.exam?.source === "seen") return "contaminated";
  if (!s.exam) return "";
  if (status !== "pass") return "fail";
  // A pass after a step that failed or was not measured is not a clean one.
  return s.steps!.every((x) => x.status === "pass") ? "untouched" : "";
}

export type RunEvidence = { backtest: DeskMetrics; validation: Validation };

const desk = (m: Seven): DeskMetrics => ({
  trades: m.total_trades, win: m.win_rate, pf: m.profit_factor, pfInfinite: m.profit_factor_infinite ?? false,
  sharpe: m.sharpe, ret: m.return_pct, dd: m.max_drawdown_pct, tpd: m.trades_per_day,
});

/** `combination` counts from 1. It may be left out only when the run has a single combination. */
export function evidenceFromRun(run: { id: string; summary: unknown }, combination?: number): RunEvidence | { error: string } {
  const s = (run.summary ?? {}) as Summary;
  const bad = { error: "That combination is not in this run." };
  // One run of AI written code: metrics only. Its trial count came with the request, so no check is filled from it.
  if (s.kind === "code") {
    const m = s.score?.in_sample ?? s.score?.all;
    if (!m) return { error: "This run produced no trades." };
    return (combination ?? 1) === 1 ? { backtest: desk(m), validation: { from: { backtest: run.id } } } : bad;
  }
  // A tested idea is one version whose steps hold the checks.
  if (s.kind === "checks" && s.idea && s.report) {
    if ((combination ?? 1) !== 1) return bad;
    const find = (name: string) => s.steps?.flatMap((x) => x.checks).find((c) => c.name === name)?.value ?? null;
    return computedEvidence(run.id, s.report.metrics, {
      dsr: s.report.dsr, pbo: s.report.pbo, wfe: find("wfe"), null: find("null"), top5: find("top5"), trials: s.report.n_trials,
      oos: examEvidence(s),
    });
  }
  if (s.kind !== "backtest" && s.kind !== "validation" && s.kind !== "code_grid") return { error: "Only a tested idea, backtest or validation run can fill a strategy." };
  if (!s.rows?.length) return { error: "This run was stored without its rows. Run it again with fewer combinations." };
  if (combination === undefined && s.rows.length > 1) return { error: `This run has ${s.rows.length} combinations. Choose which one the strategy is.` };
  const row = s.rows[(combination ?? 1) - 1];
  // A validation row is split in two periods; a backtest row is not.
  if (row?.metrics) return { backtest: desk(row.metrics), validation: { from: { backtest: run.id } } };
  if (!row?.in_sample) return bad;
  return computedEvidence(run.id, row.in_sample, {
    dsr: row.dsr ?? null,
    pbo: s.pbo?.pbo ?? null,
    wfe: s.walk_forward?.efficiency?.wfe ?? null,
    trials: s.deflated_sharpe?.n_trials ?? null,
    // A run can show a window was looked at before. It cannot show nobody had seen it, so only a final exam passes that gate.
    oos: s.oos_looks_before ? "contaminated" : "",
  });
}

function computedEvidence(id: string, m: Seven, computed: { dsr: number | null; pbo: number | null; wfe: number | null; null?: number | null; top5?: number | null; trials: number | null; oos: NonNullable<Validation["oos"]> }): RunEvidence {
  const from = Object.fromEntries(["backtest", ...Object.entries(computed).filter(([, v]) => v !== null && v !== "").map(([k]) => k)].map((k) => [k, id]));
  return { backtest: desk(m), validation: { ...computed, from } };
}

/**
 * What a hand edit may change: cost stress, cross market and locked out of sample, which are judgements.
 * Out of sample filled by a run stays as the run found it. Computed numbers are never taken from a form.
 */
export function keepJudgements(stored: Validation, sent: Validation): Validation {
  const out: Validation = { ...stored };
  if (sent.cost !== undefined) out.cost = sent.cost;
  if (sent.cross !== undefined) out.cross = sent.cross;
  if (sent.oos !== undefined && !stored.from?.oos) out.oos = sent.oos;
  return out;
}

/**
 * The checks after a new trade list is imported. Every number and pass mark was measured on the old list, so all of them
 * go. A fail or contamination mark stays: it can only hold a strategy back. Forward results are about later days.
 */
export function importedEvidence(old: Validation, sent: { dsr?: number | null; top5?: number | null; trials?: number | null }): Validation {
  const from: Record<string, string> = { backtest: "import" };
  if (old.from?.forward) from.forward = old.from.forward;
  const v: Validation = {
    dsr: sent.dsr ?? null, top5: sent.top5 ?? null, trials: sent.trials ?? null, pbo: null, wfe: null, null: null,
    cost: old.cost === "fail" ? "fail" : "", cross: old.cross === "fail" ? "fail" : "", oos: old.oos === "contaminated" || old.oos === "fail" ? old.oos : "", from,
  };
  for (const k of ["dsr", "top5", "trials"] as const) if (v[k] !== null) from[k] = "import";
  for (const k of ["cost", "cross", "oos"] as const) if (v[k] && old.from?.[k]) from[k] = old.from[k];
  return v;
}
