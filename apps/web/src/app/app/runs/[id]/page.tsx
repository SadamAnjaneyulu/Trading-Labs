import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readUniverse } from "@/lib/research/universe";
import { UniverseCard } from "@/components/UniverseCard";
import { StockExamCard } from "@/components/StockExamCard";
import type { StockExamResult } from "@/lib/engine";
import { AutoRefresh } from "@/components/AutoRefresh";
import { getGates, getSearchRun, listStrategies } from "@/lib/data";
import { requireUserId } from "@/auth";
import { RunEvidence } from "@/components/RunEvidence";
import { TradeSimulation } from "@/components/TradeSimulation";
import { TradeList } from "@/components/TradeList";
import { templateVersion } from "@/lib/research/tools";
import { checkRows, runTitle, verdict } from "@/lib/runView";
import { AttachRun } from "@/components/AttachRun";
import { RunChecks } from "@/components/RunChecks";
import { CarryOn } from "@/components/CarryOn";
import { ChecksCard, type ChecksView } from "@/components/ChecksCard";
import { carryOn, examReady } from "@/lib/checks";
import { examState } from "@/lib/research/exam";
import { ExamPanel } from "@/components/ExamPanel";
import { RunNote } from "@/components/RunNote";
import { StoredRows, ToolResultView } from "@/components/ResearchResults";
import { RowActions } from "@/components/RowActions";
import { changes, editPlan, ruleLine, type Params } from "@/lib/runEdit";
import { PageHeader, Verdict } from "@/components/ui";
import { proof, storedResult } from "@/lib/storedRun";
import { lotWarning } from "@/lib/baseCosts";

export const metadata = { title: "Stored run" };

/** One research run exactly as it was saved, so a number seen in chat can be checked against it. */
export default async function Run({ params }: { params: Promise<{ id: string }> }) {
  const run = await getSearchRun((await params).id);
  if (!run) notFound();
  if ((run.summary as { kind?: string } | null)?.kind === "window_study") redirect(`/app/studies?run=${run.id}`);
  if ((run.summary as { kind?: string } | null)?.kind === "universe") return <AllStocks run={run} />;
  if ((run.summary as { kind?: string } | null)?.kind === "chat_read") return <ChatRead run={run} />;
  if ((run.summary as { kind?: string } | null)?.kind === "stock_exam") return <StockExam run={run} />;
  const card = storedResult(run);
  const summary = (run.summary ?? {}) as { via?: string; kind?: string; status?: string; is_idea?: boolean; idea?: unknown; rows?: { params?: Record<string, unknown> }[]; score?: unknown };
  const dataset = (run.dataset ?? {}) as { symbol?: unknown; timeframe?: unknown; is_end?: string; to?: string; of?: string; edited_from?: string; execution?: Record<string, unknown>; request?: { template?: string; execution?: Record<string, unknown>; code?: string }; sources?: Record<string, string>; exam_of?: string };
  const sent = dataset.request?.execution ?? dataset.execution ?? {};
  // Runs saved before the lot size check can hold a wrong one. A saved instrument is the user's own figure.
  const lot = dataset.sources?.point_value === "saved instrument" ? null : lotWarning(dataset.symbol, dataset.execution);
  // The same rule the attach action applies: a single run of code is one combination; grids list their rows.
  const combinations =
    summary.kind === "code" ? (summary.score ? ["this run"] : [])
    : summary.idea ? ["this idea"]
    : ["backtest", "validation", "code_grid"].includes(summary.kind ?? "") ? (summary.rows ?? []).map((r) => (r.params && ruleLine({ template: dataset.request?.template, params: r.params as Params })) || "no parameters")
    : [];
  const all = combinations.length ? await listStrategies() : [];
  const strategies = all.filter((s) => !s.hasTrades);
  const hidden = all.length - strategies.length;
  // A checks run's card says where it stopped, so the page does not say it a second time.
  const line = summary.kind === "checks" ? null : verdict(run.summary);
  // Charts and checks are per combination, so only for tests that list their combinations.
  const perCombination = summary.kind !== "code" && summary.kind !== "checks" && combinations.length > 0;
  const gates = perCombination ? await getGates() : null;
  const checks = gates ? combinations.map((_, i) => checkRows(run.summary, i + 1, gates)) : [];
  const noCharts =
    summary.kind === "code_grid" ? "Charts cannot be rebuilt for AI written code yet."
    : !dataset.request ? "This run was saved before reruns were recorded, so its trades cannot be rebuilt."
    : null;
  const facts: [string, string][] = [
    ["Run id", run.id],
    ["Saved", `${run.createdAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium" })} IST`],
    ["Run by", summary.via ?? "unknown"],
    ["Combinations", String(run.combinations)],
    ...proof(run.dataset),
  ];
  const next = card?.tool === "run_checks" ? carryOn(card.result as ChecksView) : null;
  const exams = card?.tool === "run_checks" && examReady(card.result as ChecksView) ? await examState(run.userId, run) : null;
  // A stock exam neither passes nor fails the idea on its own instrument.
  const own = exams?.filter((e) => e.source !== "stocks");
  // An idea is its own source. A later run of it points back to it.
  const source = dataset.of ?? (summary.is_idea ? run.id : null);
  const settings = Object.entries(dataset.sources ?? {}).map(([k, from]) => `${k.replaceAll("_", " ")} ${sent[k]}, ${from}`);
  const before = dataset.edited_from ? await getSearchRun(dataset.edited_from) : null;
  const was = before && editPlan(before), now = editPlan(run);
  const changed = was && now ? changes(was, now) : [];
  return (
    <>
      <PageHeader title={runTitle(run.label)}
        actions={<><RowActions kind="run" id={run.id} name={runTitle(run.label)} deleted={run.deletedAt !== null} /><Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link></>}>
        {run.deletedAt ? "You deleted this run. It is out of your lists and still counts as a try." : null}
      </PageHeader>
      <RunNote runId={run.id} note={run.note} />
      {before && (
        <p className="mb-4 text-label text-dim">
          Edited from <Link href={`/app/runs/${before.id}`} className="underline">{runTitle(before.label)}</Link>.{changed.length > 0 && ` Changed ${changed.join("; ")}.`}
        </p>
      )}
      {line && <div className="mb-6"><Verdict bad={line.bad}>{line.text}</Verdict></div>}
      {card?.tool === "run_checks" && (
        <div className="mb-4">
          <ChecksCard
            r={{ ...(card.result as ChecksView), code: summary.kind === "checks" ? dataset.request?.code : undefined }}
            sat={own?.some((e) => e.status === "fail") ? "fail" : own?.some((e) => e.status === "pass") ? "pass" : null}
            action={next && source && dataset.is_end ? <CarryOn runId={source} combination={(card.result as ChecksView).combination} isEnd={dataset.is_end} {...next} /> : exams ? <ExamPanel runId={run.id} exams={exams} /> : null}
          />
          {hidden > 0 && <p className="hint mt-1">{hidden === 1 ? "1 strategy is" : `${hidden} strategies are`} not listed: they hold an imported trade list, and a run cannot replace it.</p>}
        </div>
      )}
      {summary.kind === "checks" && dataset.of && (
        <p className="mb-4 text-label text-dim">{dataset.exam_of ? "Final exam of" : "Tests of"} <Link href={`/app/runs/${dataset.exam_of ?? dataset.of}`} className="underline">this run</Link>.</p>
      )}
      {combinations.length > 0 && (
        <div className="mb-4">
          <AttachRun
            runId={run.id} combinations={combinations} strategies={strategies.map((s) => ({ id: s.id, name: s.name }))}
            instrument={typeof dataset.symbol === "string" ? dataset.symbol : ""} timeframe={typeof dataset.timeframe === "string" ? dataset.timeframe : ""}
          />
        </div>
      )}
      {card?.tool !== "run_checks" && (card ? <ToolResultView tool={card.tool} result={card.result} /> : <StoredRows rows={summary.rows} />)}
      {combinations.length > 1 && now && (
        <form action={`/app/runs/${run.id}/edit`} className="panel my-4 flex flex-wrap items-end gap-3">
          <label className="field max-w-full">
            Edit one version
            <select name="v" required defaultValue="" className="input max-w-full">
              <option value="" disabled>Choose one</option>
              {combinations.map((c, i) => <option key={i} value={i + 1}>{`${i + 1}. ${c}`}</option>)}
            </select>
          </label>
          <button type="submit" className="btn">{summary.kind === "code_grid" ? "Edit or test it" : "Edit it"}</button>
        </form>
      )}
      {(summary.kind === "backtest" || summary.kind === "validation") && Boolean(dataset.request) && combinations.length > 0 && (
        <RunChecks runId={run.id} combinations={combinations} isEnd={dataset.is_end ?? dataset.to ?? ""} />
      )}
      {summary.kind === "bulk" && summary.status !== "failed_to_start" && <RunChecks runId={run.id} combinations={[]} count={run.combinations} isEnd={dataset.is_end ?? ""} />}
      {summary.kind === "checks" && templateVersion(dataset.request) && <div className="my-6 space-y-6"><TradeList runId={run.id} combination={1} /><TradeSimulation runId={run.id} combination={1} /></div>}
      {perCombination && <RunEvidence runId={run.id} combinations={combinations} checks={checks} noCharts={noCharts} />}
      <section className="panel my-6">
        <h2 className="panel-title">Proof this ran</h2>
        <dl className="grid gap-x-6 gap-y-1 text-label sm:grid-cols-[max-content_1fr]">
          {facts.map(([k, v]) => (
            <div key={k} className="contents"><dt className="text-mute">{k}</dt><dd className="num break-all">{v}</dd></div>
          ))}
        </dl>
        {settings.length > 0 && !summary.idea && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Settings used">
            {settings.map((t) => <li key={t} className="chip">{t}</li>)}
          </ul>
        )}
        {lot && <p className="mt-3 text-label text-loss">{lot}</p>}
      </section>
      <details className="mt-4">
        <summary className="cursor-pointer text-label text-dim">Everything stored for this run</summary>
        <pre className="mt-2 max-h-96 overflow-auto rounded-[var(--r-ctl)] border border-line bg-panel p-3 text-label">{JSON.stringify({ grid: run.grid, dataset: run.dataset, summary: run.summary }, null, 2)}</pre>
      </details>
    </>
  );
}

function StockExam({ run }: { run: { id: string; label: string; summary: unknown; dataset: unknown; note: string | null; deletedAt: Date | null } }) {
  const of = (run.dataset as { exam_of?: string } | null)?.exam_of;
  return (
    <>
      <PageHeader title={runTitle(run.label)}
        actions={<><RowActions kind="run" id={run.id} name={runTitle(run.label)} deleted={run.deletedAt !== null} editable={false} /><Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link></>} />
      <RunNote runId={run.id} note={run.note} />
      {of && <p className="mb-4 text-label text-dim">Stock exam of <Link href={`/app/runs/${of}`} className="underline">this run</Link>.</p>}
      <StockExamCard r={run.summary as StockExamResult & { different?: string[] }} />
    </>
  );
}

async function AllStocks({ run }: { run: { id: string; label: string; summary: unknown; deletedAt: Date | null } }) {
  const view = await readUniverse(await requireUserId(), run).catch((e: Error) => ({ kind: "universe" as const, id: run.id, state: e.message }));
  const running = !("head" in view && view.head) && !/failed|did not start/.test(view.state ?? "");
  return (
    <>
      <PageHeader title={runTitle(run.label)}
        actions={<><RowActions kind="run" id={run.id} name={runTitle(run.label)} deleted={run.deletedAt !== null} editable={false} /><Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link></>}>
        {running ? "This page updates by itself." : "Saved by the server when the test ran. The model cannot write or change it."}
      </PageHeader>
      {running && <AutoRefresh seconds={30} />}
      <UniverseCard r={view} canOpen />
    </>
  );
}

/** Days the chat agent read for one question. Nothing to rerun: the answer stays in the chat. */
function ChatRead({ run }: { run: { label: string; combinations: number; dataset: unknown } }) {
  const d = run.dataset as { market: string; symbol: string; from: string; to: string };
  return (
    <>
      <PageHeader title={runTitle(run.label)} actions={<Link href="/app/runs" className="btn-ghost btn-sm">All runs</Link>}>
        The agent read these days for this question, so they count as seen. The answer is in the <Link href="/app/assistant" className="underline">agent chat</Link>.
      </PageHeader>
      <p className="num">{d.symbol === "*" ? "Every share" : d.symbol} ({d.market}), {d.from} to {d.to}. Counted as {run.combinations.toLocaleString("en-US")} {run.combinations === 1 ? "try" : "tries"}.</p>
    </>
  );
}
