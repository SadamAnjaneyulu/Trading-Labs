"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { daysSoFar, freeze, loadExams, startExam, startFrozen } from "@/app/examActions";
import { niceDay } from "@/lib/format";
import { instrumentName } from "@/lib/holdings";
import { runTitle } from "@/lib/runView";
import type { ExamChoices, ExamOption, ExamState, SeenBy } from "@/lib/research/exam";
import { ErrorNote } from "./ui";

const span = (a: { first: string; last: string }) => `${niceDay(a.first)} to ${niceDay(a.last)}`;
/** Never "100 in 100": no exam is certain. */
const shown = (x: number) => Math.min(99, Math.round(x));
const odds = (x: number | null) => (x === null ? "Its odds cannot be worked out." : `An idea as good as its backtest would pass about ${shown(x)} times in 100.`);

/** Who saw some days, with a link to the run. Open ends mean the run did not record where it started or stopped. */
export function SeenRows({ rows }: { rows: SeenBy[] }) {
  return (
    <ul className="mt-1 space-y-1 text-[14.5px] text-dim">
      {rows.map((s, i) => (
        <li key={i}>
          {s.runId ? <Link href={`/app/runs/${s.runId}`} className="underline">{runTitle(s.what)}</Link> : runTitle(s.what)}
          {`, ${instrumentName(s.instrument)}`}<span className="num">{`, ${s.first <= "1900" ? "from the first day" : niceDay(s.first)} to ${s.last >= "9999" ? "the last day" : niceDay(s.last)}`}</span>
          {s.note && <span className="text-caution">{`. ${s.note}`}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Step 6. Nothing here reads a held back price until the user presses twice, and the days, rule and settings are fixed before that. */
export function ExamPanel({ runId, exams }: { runId: string; exams: ExamState[] }) {
  const router = useRouter();
  const [c, setC] = useState<ExamChoices | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  /** The tick shows at once; the days it frees come when they are counted. */
  const [tick, setTick] = useState<boolean | null>(null);
  const [wait, setWait] = useState("");
  const [so, setSo] = useState<{ have: number; days: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const go = <T,>(call: () => Promise<{ ok: true; data: T } | { ok: false; error: string }>, then: (d: T) => void) => start(async () => {
    setError(null);
    try {
      const r = await call();
      if (r.ok) then(r.data); else setError(r.error);
    } catch {
      setError("The app did not answer. Open the choices again to see whether the exam ran.");
      setC(null);
    }
    setSure(null);
    setTick(null);
  });
  const load = (different: boolean) => go(() => loadExams(runId, different), setC);
  const open = (r: { runId: string }) => router.push(`/app/runs/${r.runId}`);
  const press = (o: ExamOption) => go(() => startExam({ runId, first: o.first, last: o.last, different: c!.different }), open);
  const failed = exams.some((e) => e.status === "fail"), waiting = exams.find((e) => e.status === "waiting" && !failed);

  const option = (o: ExamOption, title: string, text: string, ask: string, yes: string) => (
    <li key={o.first} className="py-3 first:pt-0">
      <p className="font-medium">{title}</p>
      <p className="mt-0.5 text-[14.5px] text-dim">{text}</p>
      {sure === o.first && <p className="mt-1 text-[14.5px] text-caution" role="status">{ask}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" disabled={pending} onClick={() => (sure === o.first ? press(o) : setSure(o.first))}>{pending && sure === o.first ? "Testing" : sure === o.first ? yes : "Choose this"}</button>
        {sure === o.first && !pending && <button type="button" className="btn-ghost btn-sm" onClick={() => setSure(null)}>Not now</button>}
      </div>
    </li>
  );

  return (
    <div className="mt-2 max-w-[72ch]">
      {exams.map((e) => (
        <p key={e.id} className="mb-2 text-[15px]">
          {e.status === "waiting"
            ? <>Frozen on {niceDay(new Date(Date.parse(e.created) + 5.5 * 3_600_000).toISOString())}. Its exam is the first <span className="num">{e.days}</span> trading days from {niceDay(e.firstDay)}.{so && <span className="num">{` ${so.have} of ${so.days} stored so far.`}</span>}</>
            : <>{e.source === "unseen" ? "Exam on unseen days" : "Exam on new days"}, <span className={e.status === "pass" ? "font-medium text-gain" : "font-medium text-loss"}>{e.status === "pass" ? "passed" : "failed"}</span>. <Link href={`/app/runs/${e.resultId}`} className="underline">Open the result</Link></>}
        </p>
      ))}
      {failed && <p className="text-[14.5px] text-dim">This exact rule is finished. A changed rule is a new idea and starts again from step 1.</p>}
      {waiting && (so && so.have >= so.days
        ? <button type="button" className="btn btn-sm" disabled={pending} onClick={() => go(() => startFrozen(waiting.id), open)}>{pending ? "Testing" : "Sit the exam"}</button>
        : <button type="button" className="btn-ghost btn-sm" disabled={pending} onClick={() => go(() => daysSoFar(waiting.id), setSo)}>{pending ? "Counting" : "Count the days so far"}</button>)}

      {!failed && !c && (!waiting || exams.length < 2) && (
        <div className={exams.length ? "mt-2" : ""}>
          {!exams.length && <p className="mb-2 text-[14.5px] text-dim">An exam uses days no idea was built on. You choose it here, before any result.</p>}
          <button type="button" className={exams.length ? "btn-ghost btn-sm" : "btn btn-sm"} disabled={pending} onClick={() => load(false)}>{pending ? "Counting days" : exams.length ? "Other exams for this idea" : "See the exams that fit"}</button>
        </div>
      )}

      {!failed && c && (
        <div className="space-y-3">
          {c.failed.length > 0 && <p className="text-[14.5px] text-caution">Step {c.failed.join(" and ")} did not pass. A pass here would not change that, and the days are used up all the same.</p>}
          {c.ask.length > 0 && (
            <div className="rounded-[6px] border border-line p-3">
              <p className="text-[14.5px]">These rules ran on an index that moves with {instrumentName(c.instrument)}. If yours is the same kind of rule, those days are not fresh for it.</p>
              <SeenRows rows={c.ask} />
              <label className="mt-2 flex items-start gap-2 text-[15px]">
                <input type="checkbox" className="mt-1.5 accent-[var(--color-accent)]" checked={tick ?? c.different} disabled={pending} onChange={(e) => { setTick(e.target.checked); load(e.target.checked); }} />
                Mine is a different kind of rule from all of these{tick !== null && <span className="text-mute">, counting days</span>}
              </label>
            </div>
          )}
          <ul className="divide-y divide-line-soft">
            {c.unseen.map((o) => option(o, `Unseen days, ${span(o)}`,
              `${o.sessions} trading days nobody has seen. This uses them up for every idea on ${instrumentName(c.instrument)}. ${odds(o.odds)}`,
              "This cannot be undone. The result is kept, pass or fail.", `Yes, use these ${o.sessions} days`))}
            {!exams.some((e) => e.source === "new_days") && (
              <li className="py-3 first:pt-0">
                <p className="font-medium">Days that have not happened yet</p>
                <p className="mt-0.5 text-[14.5px] text-dim">The rule is frozen today and examined later. Any number of ideas can wait for the same days, so nothing is used up.</p>
                <div className="mt-2 flex flex-wrap items-end gap-2">
                  <label className="field">
                    How long
                    <select className="input" value={wait} onChange={(e) => setWait(e.target.value)}>
                      <option value="">Choose a length</option>
                      {c.waits.map((w) => <option key={w.days} value={w.days}>{`${w.months} months, ${w.days} trading days${w.odds === null ? "" : `, passes about ${shown(w.odds)} in 100`}`}</option>)}
                    </select>
                  </label>
                  <button type="button" className="btn" disabled={pending || !wait} onClick={() => go(() => freeze(runId, Number(wait)), () => { setC(null); router.refresh(); })}>Freeze it</button>
                </div>
              </li>
            )}
            {c.looks.map((o) => option(o, `Days already seen, ${span(o)}`,
              `${o.sessions} trading days that were already shown. This is a look, not an exam: a pass proves nothing, a fail still counts against the idea.`,
              "The result will be marked as already seen.", "Yes, look at them"))}
          </ul>
          {c.sharpe !== null && <p className="hint">The odds use this idea&apos;s own backtest Sharpe of {c.sharpe.toFixed(2)}, which usually flatters. An idea with no edge passes 5 times in 100.</p>}
          {!c.unseen.length && (
            <div>
              <p className="text-[14.5px] text-dim">
                {c.tooShort ? `Only ${c.tooShort} unseen trading days are left here, too few to say anything (it takes 30).` : "No unseen days are left here for this kind of rule."}
                {c.seen.length > 0 && " Who has seen the others:"}
              </p>
              <SeenRows rows={c.seen} />
            </div>
          )}
        </div>
      )}
      {error && <div className="mt-2"><ErrorNote>{error}</ErrorNote></div>}
    </div>
  );
}
