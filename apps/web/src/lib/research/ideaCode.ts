import "server-only";
/** The gated tests for AI written code. The sandbox runs the code, the engine works out every number. */
import { runPythonJobs, type CodeJob } from "@/lib/codeRunner";
import { engine, EngineError, type ChecksResult, type ExamResult } from "@/lib/engine";
import { barsToCsv, codeBars, type Slot } from "./bars";
import { costProbes, ignoredCosts, type FilledExecution, type IdeaSeries } from "./idea";
import { compareCut, pickCuts, type TradePair } from "./lookahead";

export const STRESS_MULTIPLE = 2;
/** Entries checked against a changed future. */
const FUTURES = 10;

export type CodeIdea = {
  series: IdeaSeries & { start?: string; end?: string }; isEnd: string; inSampleEnd: string; code: string;
  params: Record<string, string | number | boolean>; execution: FilledExecution; lowestPrice: number;
};

const csv = (t: TradePair[]) => t.map(([ts, pnl]) => `${ts},${pnl}`).join("\n");

async function run(a: Pick<CodeIdea, "code" | "execution" | "params">, bars: Awaited<ReturnType<typeof codeBars>>, jobs: CodeJob[]) {
  const r = await runPythonJobs(a.code, barsToCsv(bars), a.execution, a.params, jobs);
  if (!r.ok) throw new EngineError(`The code failed: ${r.error}${r.trace ? `\n${r.trace}` : ""}`);
  return r.runs;
}

/** `gates` holds the pass marks, the earlier tries and the steps to go past, as for a template. */
export async function runCodeIdea(slot: Slot, a: CodeIdea, gates: Record<string, unknown>): Promise<ChecksResult> {
  // The code gets the in sample bars only, so nothing it does can depend on the held back days.
  const dev = await codeBars(slot, { ...a.series, end: a.inSampleEnd });
  const cuts = pickCuts(dev.columns.session_date as string[], 2);
  const x = a.execution, m = STRESS_MULTIPLE;
  const probes = costProbes(x, a.lowestPrice);
  const runs = await run(a, dev, [
    { name: "base" },
    { name: "stressed", execution: { cost_per_contract: x.cost_per_contract * m, slippage_points: x.slippage_points * m, fee_pct: x.fee_pct * m } },
    ...cuts.map((cut) => ({ name: `cut ${cut}`, cut })),
    ...probes,
    // Last, so a slow strategy gives up some of these and not the runs above.
    { name: "futures", futures: FUTURES },
  ]);
  const base = runs.base.trades;
  const problem = ignoredCosts(base, Object.fromEntries(probes.map((p) => [p.name, runs[p.name].trades])), x, a.lowestPrice);
  if (problem) throw new EngineError(problem);
  const cmp = cuts.map((cut) => compareCut(base, { cut, last_ts: runs[`cut ${cut}`].last_ts, trades: runs[`cut ${cut}`].trades }));
  const future = runs.futures.futures;
  if (future?.two_way)
    throw new EngineError(
      "The code picks a trade's side with prices not known when it fills: the trade wins whether later prices jump or collapse. No result was kept. " +
      "Decide the side from the bars before the entry bar, and call test_idea again.",
    );
  if (future?.entry_bar)
    throw new EngineError(
      "The code chooses entries with the entry bar's own high, low, close or volume, which are not known when it fills at that bar's open. No result was kept. " +
      "Decide from the bars before it and enter at the next bar's open. For a stop, limit or closing order, enter at the open after the bar that reached it, tell the user, and call test_idea again.",
    );
  const { start, end, ...series } = a.series;
  const body = {
    ...series, start, end, params: a.params, trades_csv: csv(base), entries: runs.base.entries, stressed_csv: csv(runs.stressed.trades),
    lookahead_changed: cmp.length || future?.probes ? cmp.reduce((n, c) => n + c.only_in_full + c.only_in_cut, future?.changed ?? 0) : null,
    lookahead_compared: cmp.reduce((n, c) => n + c.compared_full, future?.compared ?? 0),
    execution: x, is_end: a.isEnd, stress_multiple: m, ...gates,
  };
  return slot(() => engine.codeChecks(body));
}

/** The final exam of a rule in code: its trades on the bars before the exam, and on the bars up to the exam's last day. */
export async function runCodeExam(slot: Slot, a: Pick<CodeIdea, "series" | "code" | "params" | "execution">, span: { first: string; last: string; from: string; until: string | null }, rule: unknown): Promise<ExamResult> {
  const before = await run(a, await codeBars(slot, { ...a.series, end: span.from }), [{ name: "base" }]);
  // This run sees the exam days, so whatever the code prints or raises in it could carry them. None of it is passed on.
  const end = span.until ?? undefined;
  const full = await run(a, await codeBars(slot, { ...a.series, end }), [{ name: "base" }]).catch((e: unknown) => {
    const slow = e instanceof Error && e.message.startsWith("The code ran longer");
    throw new EngineError(
      (slow ? "The code ran too long on the full history, exam days included. " : "The code ran on the days before the exam but failed on the run that includes the exam days. ") +
      "Its own error message is not shown, because it could carry rows from those days. Common causes are a case the earlier days never had (a gap, a short session, a zero volume bar) or running out of time on the longer history. No result was kept and the days are not used up.",
    );
  });
  return slot(() => engine.codeExam({
    ...a.series, end, before_csv: csv(before.base.trades), before_entries: before.base.entries, full_csv: csv(full.base.trades), full_entries: full.base.entries,
    execution: a.execution, first: span.first, last: span.last, rule,
  }));
}
