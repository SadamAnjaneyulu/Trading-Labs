"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { daysSoFar, freeze, loadExams, restart, startExam, startFrozen, startStocks, stocksSoFar, type Exams } from "@/app/examActions";
import { niceDay } from "@/lib/format";
import { instrumentName } from "@/lib/holdings";
import { runTitle } from "@/lib/runView";
import { clockTime } from "@/lib/examLists";
import type { ExamOption, ExamState, SeenBy } from "@/lib/research/exam";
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

/** Asks GitHub how far a stock exam is, once a minute, and opens nothing by itself. */
function StocksRunning({ exam }: { exam: ExamState }) {
  const router = useRouter();
  const [now, setNow] = useState<{ state: string; failed: boolean }>({ state: "Asking GitHub how far it is.", failed: false });
  const [pending, start] = useTransition();
  useEffect(() => {
    let on = true;
    const ask = async () => {
      const r = await stocksSoFar(exam.id).catch(() => null);
      if (!on || !r) return;
      if (!r.ok) setNow({ state: r.error, failed: false });
      else if (r.data.resultId) router.refresh();
      else setNow(r.data);
    };
    ask();
    const t = setInterval(ask, 60_000);
    return () => { on = false; clearInterval(t); };
  }, [exam.id, router]);
  const again = () => start(async () => {
    const r = await restart(exam.id).catch(() => null);
    setNow({ failed: false, state: r?.ok ? "Started again with the same stocks and days." : r?.error ?? "The app did not answer. Try again." });
  });
  return (
    <div className="mb-2 text-[15px]">
      <p>Exam on 50 stocks, <span className="num">{exam.days}</span> trading days. <span className="text-dim" role="status">{now.state}{!now.failed && " It should take 5 to 10 minutes, and you can leave this page."}</span></p>
      {now.failed && <button type="button" className="btn-ghost btn-sm mt-1" disabled={pending} onClick={again}>{pending ? "Starting" : "Run it again, same stocks"}</button>}
    </div>
  );
}

const EXAM_NAME: Record<string, string> = { unseen: "Exam on unseen days", new_days: "Exam on new days", stocks: "Exam on 50 stocks" };

/** Step 6. Nothing here reads a held back price until the user presses twice, and the days, rule and settings are fixed before that. */
export function ExamPanel({ runId, exams }: { runId: string; exams: ExamState[] }) {
  const router = useRouter();
  const [c, setC] = useState<Exams | null>(null);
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
  const pressStocks = (o: ExamOption) => go(() => startStocks({ runId, first: o.first, last: o.last, different: c!.different }), () => { setC(null); router.refresh(); });
  const load = (different: boolean) => go(() => loadExams(runId, different), setC);
  const open = (r: { runId: string }) => router.push(`/app/runs/${r.runId}`);
  const press = (o: ExamOption) => go(() => startExam({ runId, first: o.first, last: o.last, different: c!.different }), open);
  // A stock exam says how the kind of rule does on stocks. It neither passes nor fails this rule on its own instrument.
  const own = exams.filter((e) => e.source !== "stocks"), failed = own.some((e) => e.status === "fail"), waiting = own.find((e) => e.status === "waiting" && !failed);

  const option = (o: ExamOption, title: string, text: React.ReactNode, ask: string, yes: string, key = o.first, go_ = () => press(o)) => (
    <li key={key} className="py-3 first:pt-0">
      <p className="font-medium">{title}</p>
      <div className="mt-0.5 text-[14.5px] text-dim">{text}</div>
      {sure === key && <p className="mt-1 text-[14.5px] text-caution" role="status">{ask}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn btn-sm" disabled={pending} onClick={() => (sure === key ? go_() : setSure(key))}>{pending && sure === key ? "Starting" : sure === key ? yes : "Choose this"}</button>
        {sure === key && !pending && <button type="button" className="btn-ghost btn-sm" onClick={() => setSure(null)}>Not now</button>}
      </div>
    </li>
  );

  const asked = c ? [...c.ask, ...c.stocks.ask] : [], st = c?.stocks.option;

  return (
    <div className="mt-2 max-w-[72ch]">
      {exams.map((e) => e.status === "running" && !e.of ? <StocksRunning key={e.id} exam={e} /> : (
        <p key={e.id} className="mb-2 text-[15px]">
          {e.status === "waiting"
            ? <>Frozen on {niceDay(new Date(Date.parse(e.created) + 5.5 * 3_600_000).toISOString())}. Its exam is the first <span className="num">{e.days}</span> trading days from {niceDay(e.firstDay)}.{so && <span className="num">{` ${so.have} of ${so.days} stored so far.`}</span>}</>
            : <>{EXAM_NAME[e.source]}{e.of && `, sat by ${runTitle(`: ${e.of}`).slice(2)}, the same kind of rule`}, {e.status === "running" ? "running" : <><span className={e.status === "pass" ? "font-medium text-gain" : "font-medium text-loss"}>{e.status === "pass" ? "passed" : "failed"}</span>. <Link href={`/app/runs/${e.resultId}`} className="underline">Open the result</Link></>}</>}
        </p>
      ))}
      {failed && <p className="text-[14.5px] text-dim">This exact rule is finished. A changed rule is a new idea and starts again from step 1.</p>}
      {waiting && (so && so.have >= so.days
        ? <button type="button" className="btn btn-sm" disabled={pending} onClick={() => go(() => startFrozen(waiting.id), open)}>{pending ? "Testing" : "Sit the exam"}</button>
        : <button type="button" className="btn-ghost btn-sm" disabled={pending} onClick={() => go(() => daysSoFar(waiting.id), setSo)}>{pending ? "Counting" : "Count the days so far"}</button>)}

      {!failed && !c && (!waiting || own.length < 2) && (
        <div className={exams.length ? "mt-2" : ""}>
          {!exams.length && <p className="mb-2 text-[14.5px] text-dim">An exam uses days no idea was built on. You choose it here, before any result.</p>}
          <button type="button" className={exams.length ? "btn-ghost btn-sm" : "btn btn-sm"} disabled={pending} onClick={() => load(false)}>{pending ? "Counting days" : exams.length ? "Other exams for this idea" : "See the exams that fit"}</button>
        </div>
      )}

      {!failed && c && (
        <div className="space-y-3">
          {c.late && (
            <p className="text-[14.5px] text-caution">
              {c.late === "overnight" ? "This rule holds positions overnight, which prop firm accounts do not allow."
                : `This rule can hold positions until ${clockTime(c.late)} Chicago, and some prop firms close them at 3:10 PM.`}
              {" "}An exam uses its days up. If this rule is for a prop account, test it again with closing hours first.
            </p>
          )}
          {c.failed.length > 0 && <p className="text-[14.5px] text-caution">Step {c.failed.join(" and ")} did not pass. A pass here would not change that, and the days are used up all the same.</p>}
          {asked.length > 0 && (
            <div className="rounded-[var(--r-ctl)] border border-line p-3">
              <p className="text-[14.5px]">These rules ran on {c.ask.length > 0 && `an index that moves with ${instrumentName(c.instrument)}`}{c.ask.length > 0 && c.stocks.ask.length > 0 && " or on "}{c.stocks.ask.length > 0 && "a stock"}. If yours is the same kind of rule, those days are not fresh for it.</p>
              <SeenRows rows={asked} />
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
            {st && option(st, `${st.size} stocks nobody has opened, ${span(st)}`, <>
              <p>{`${st.sessions} trading days. The stocks are drawn at random when you press, from ${st.unopened} unopened ones that were among the ${st.ranked.toLocaleString("en-US")} most traded of ${st.year}. ${odds(st.odds)}`}</p>
              <p className="mt-1">{`Each trade pays ${st.fee_pct}% charges and ${st.slippage_pct}% slippage a fill. A pass means the idea works on stocks. It is not a pass on ${instrumentName(c.instrument)}.`}</p>
              {st.index.length > 0 && <div className="mt-1 text-caution">This kind of rule was already shown on an index over some of these days, and stocks move with it, so a pass here says less.<SeenRows rows={st.index} /></div>}
            </>, "This cannot be undone. This kind of rule gets one stock exam, and a changed version is the same kind.", `Yes, draw ${st.size} stocks`, "stocks", () => pressStocks(st))}
            {!own.some((e) => e.source === "new_days") && (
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
          {c.stocks.why && !exams.some((e) => e.source === "stocks") && <p className="text-[14.5px] text-dim">No stock exam for this idea. {c.stocks.why}</p>}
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
