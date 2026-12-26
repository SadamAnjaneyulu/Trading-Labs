import Link from "next/link";
import type { StrategyRow } from "@/lib/data";
import { STAGES } from "@/lib/constants";
import { STEP_NAMES } from "@/lib/checks";
import { num } from "@/lib/format";
import { Pane } from "./ui";

export type Week = {
  runs: number; combinations: number; checked: number; backtest: number; five: number; exam: number;
  examWaiting: { id: string; title: string; at: Date }[];
  stoppedRuns: { id: string; title: string; at: Date; step: string }[];
};
export type LedgerRow = { id: string; title: string; createdAt: Date; outcome: { bad: boolean; text: string } | null };

type Decision = { tone: "loss" | "caution"; title: string; line: string; href: string; act: string };
const DOT = { loss: "bg-loss-soft text-loss", caution: "bg-caution/15 text-caution" };
const when = (d: Date) => {
  const today = new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" }) === d.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata" });
  return today ? d.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
};

/** Things only the user can settle, from the runs and strategies as stored. */
export function decisions(rows: StrategyRow[], week: Week): Decision[] {
  return [
    ...week.examWaiting.map((r) => ({ tone: "caution" as const, title: `${r.title} passed steps 1 to 5`, line: "The final exam is yours to start.", href: `/app/runs/${r.id}`, act: "Open" })),
    ...rows.filter((r) => r.stage === "idea" && !r.rules.trim()).map((s) => ({ tone: "caution" as const, title: `${s.name} has no rules`, line: "It cannot be tested until they are written.", href: `/app/strategies/${s.id}`, act: "Write" })),
    ...week.stoppedRuns.map((r) => ({ tone: "loss" as const, title: `${r.title} stopped at ${STEP_NAMES[r.step as keyof typeof STEP_NAMES] ?? r.step}`, line: "Go on to the next test, or drop it.", href: `/app/runs/${r.id}`, act: "Open" })),
  ].slice(0, 6);
}

export function DeskView({ rows, week, ledger, now, tape, sessions, idea }: {
  rows: StrategyRow[]; week: Week; ledger: LedgerRow[]; now: Date; tape: React.ReactNode; sessions: React.ReactNode; idea: React.ReactNode;
}) {
  const count = (...stages: string[]) => rows.filter((r) => stages.includes(r.stage)).length;
  const waiting = decisions(rows, week);
  const forward = rows.filter((r) => (r.stage === "paper" || r.stage === "live") && r.forward?.sharpe != null);
  const funnel = [
    { label: "Ideas tested", n: week.checked },
    { label: "Passed backtest", n: week.backtest },
    { label: "Passed steps 1 to 5", n: week.five },
    { label: "Passed final exam", n: week.exam },
  ];
  const top = Math.max(1, ...funnel.map((f) => f.n));
  const stageMax = Math.max(1, ...STAGES.map((s) => count(s.id)));
  const date = now.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
  const kpis = [
    { label: "Strategies", value: String(rows.length), foot: `${count("live")} live, ${count("paper")} on paper` },
    { label: "Runs this week", value: week.runs.toLocaleString("en-US"), foot: `${week.combinations.toLocaleString("en-US")} combinations` },
    { label: "Passed steps 1 to 5", value: String(week.five), foot: `of ${week.checked} checked this week` },
    { label: "Final exams waiting", value: String(week.examWaiting.length), foot: week.examWaiting.length ? "yours to start" : "none" },
  ];
  return (
    <div className="@container space-y-4">
      {tape}
      <header className="flex flex-wrap items-end justify-between gap-4 pt-2">
        <div>
          <p className="num text-label text-mute">{date} IST</p>
          <h1 className="mt-1 text-page font-semibold tracking-[-.01em]">
            {waiting.length ? `${waiting.length} ${waiting.length === 1 ? "decision waits" : "decisions wait"} on you` : "Nothing waits on you"}
          </h1>
        </div>
        <div className="flex gap-2"><Link href="/app/runs" className="btn">All runs</Link><Link href="/app/strategies/new" className="btn-primary">New test</Link></div>
      </header>
      {idea}

      <dl className="grid grid-cols-2 overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel @3xl:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="-mb-px -mr-px border-b border-r border-line px-4 py-3">
            <dt className="text-label text-dim">{k.label}</dt>
            <dd className="num mt-1 text-figure font-medium">{k.value}</dd>
            <dd className="num mt-1 text-caption text-mute">{k.foot}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-4 @4xl:grid-cols-2">
        <Pane title="Decisions waiting" aside={waiting.length ? "final exams first" : undefined}>
          {waiting.length ? (
            <ul className="-my-1 divide-y divide-line-soft">
              {waiting.map((d) => (
                <li key={d.href + d.title} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-2.5">
                  <span aria-hidden className={`grid size-6 place-items-center rounded-full text-caption font-bold ${DOT[d.tone]}`}>{d.tone === "loss" ? "✕" : "!"}</span>
                  <span className="min-w-0"><b className="block truncate text-body font-semibold">{d.title}</b><span className="block text-label text-dim">{d.line}</span></span>
                  <Link href={d.href} className="btn btn-sm">{d.act}</Link>
                </li>
              ))}
            </ul>
          ) : <p className="text-body text-mute">Every run and strategy is settled.</p>}
        </Pane>
        <Pane title="This week's search against luck" aside={`${week.combinations.toLocaleString("en-US")} combinations, ${week.runs} runs`}>
          <ul className="space-y-3">
            {funnel.map((f, i) => (
              <li key={f.label} className="grid grid-cols-[10rem_minmax(0,1fr)_2.5rem] items-center gap-3 text-body">
                <span className="text-dim">{f.label}</span>
                <span className="h-3 rounded-[3px] bg-raise"><i className={`block h-3 rounded-[3px] ${i === funnel.length - 1 ? "bg-gain" : "bg-accent"}`} style={{ width: `${(f.n / top) * 100}%` }} /></span>
                <span className={`num text-right ${f.n ? "font-semibold" : "text-mute"}`}>{f.n}</span>
              </li>
            ))}
          </ul>
        </Pane>
      </div>

      <div className="grid gap-4 @4xl:grid-cols-2">
        <Pane title="Market sessions, India time" aside="regular hours">{sessions}</Pane>
        <Pane title="Strategy pipeline" aside="how far each strategy got">
          <ul className="space-y-2.5">
            {STAGES.map((s) => {
              const n = count(s.id);
              return (
                <li key={s.id} className="grid grid-cols-[9rem_minmax(0,1fr)_2.5rem] items-center gap-3 text-body">
                  <span className="truncate text-dim">{s.name}</span>
                  <span className="h-3 rounded-[3px] bg-raise"><i className={`block h-3 rounded-[3px] ${s.id === "killed" ? "bg-line-strong" : "bg-accent"}`} style={{ width: `${(n / stageMax) * 100}%` }} /></span>
                  <span className={`num text-right ${n ? "font-semibold" : "text-mute"}`}>{n}</span>
                </li>
              );
            })}
          </ul>
        </Pane>
      </div>

      <div className={`grid gap-4 ${forward.length ? "@4xl:grid-cols-2" : ""}`}>
        {forward.length > 0 && (
          <Pane title="Forward against backtest" aside="Sharpe" flush>
            <table className="table">
              <thead><tr><th>Strategy</th><th>Stage</th><th className="text-right!">Backtest</th><th className="text-right!">Forward</th><th className="text-right!">Kept</th></tr></thead>
              <tbody>
                {forward.map((s) => {
                  const kept = s.backtest?.sharpe ? ((s.forward.sharpe ?? 0) / s.backtest.sharpe) * 100 : null;
                  return (
                    <tr key={s.id}>
                      <td><Link href={`/app/strategies/${s.id}`} className="hover:underline">{s.name}</Link></td>
                      <td className="text-dim">{STAGES.find((x) => x.id === s.stage)?.name ?? s.stage}</td>
                      <td className="num">{num(s.backtest?.sharpe)}</td>
                      <td className="num">{num(s.forward.sharpe)}</td>
                      <td className={`num ${kept == null ? "" : kept >= 50 ? "text-gain" : "text-caution"}`}>{kept == null ? "n/a" : `${kept.toFixed(0)}%`}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Pane>
        )}
        <Pane title="Research ledger" aside={<Link href="/app/runs" className="hover:underline">every run</Link>}>
          {ledger.length ? (
            <ol className="-my-1 divide-y divide-line-soft">
              {ledger.map((r) => (
                <li key={r.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 py-2.5">
                  <span aria-hidden className={`mt-1.5 h-3 w-1 rounded-full ${!r.outcome ? "bg-line-strong" : r.outcome.bad ? "bg-loss" : "bg-gain"}`} />
                  <span className="min-w-0">
                    <Link href={`/app/runs/${r.id}`} className="block truncate text-body font-semibold hover:underline">{r.title}</Link>
                    <span className="block text-label text-dim">{r.outcome?.text ?? "Open the run to read its result."}</span>
                  </span>
                  <span className="num text-label text-mute">{when(r.createdAt)}</span>
                </li>
              ))}
            </ol>
          ) : <p className="text-body text-mute">No run yet.</p>}
        </Pane>
      </div>
    </div>
  );
}
