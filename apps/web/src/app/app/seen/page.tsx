import Link from "next/link";
import { Suspense } from "react";
import { requireUserId } from "@/auth";
import { SeenRows } from "@/components/ExamPanel";
import { Empty, PageHeader } from "@/components/ui";
import { niceDay } from "@/lib/format";
import { instrumentName } from "@/lib/holdings";
import { runTitle } from "@/lib/runView";
import { examList, seenPage, tradingDays, type SeenInstrument } from "@/lib/research/exam";

export const metadata = { title: "Seen days" };

const RESULT: Record<string, [string, string]> = { waiting: ["Waiting", "text-dim"], running: ["Running", "text-dim"], pass: ["Passed", "text-gain"], fail: ["Failed", "text-loss"] };

export default async function SeenDays() {
  const userId = await requireUserId();
  const [list, exams] = await Promise.all([seenPage(userId), examList(userId)]);
  return (
    <>
      <PageHeader title={list.length ? `${list.filter((x) => x.left.length > 0).length} of ${list.length} held back ${list.length === 1 ? "stretch is" : "stretches are"} still unseen` : "Seen days"} />
      {exams.length > 0 && (
        <section className="mb-6 rounded-[var(--r-pane)] border border-line bg-panel">
          <div className="flex items-baseline justify-between border-b border-line px-4 py-3"><h2 className="text-title font-semibold">Final exams</h2><span className="num text-label text-mute">{exams.length}</span></div>
          <ul className="divide-y divide-line-soft">
            {exams.map((e) => (
              <li key={e.id} className="flex items-baseline justify-between gap-4 px-4 py-3">
                <div className="min-w-0">
                  <Link href={`/app/runs/${e.resultId ?? e.runId}`} className="font-medium hover:underline">{runTitle(`: ${e.label}`).slice(2)}</Link>
                  <p className="text-label text-dim">{e.lastDay ? `${e.source === "stocks" ? "50 stocks, " : ""}${e.days} trading days, ${niceDay(e.firstDay)} to ${niceDay(e.lastDay)}` : `The first ${e.days} trading days from ${niceDay(e.firstDay)}`}</p>
                </div>
                <span className={`font-medium ${RESULT[e.status]?.[1] ?? ""}`}>{RESULT[e.status]?.[0] ?? e.status}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!list.length && <Empty title="No days are held back yet"><Link href="/app/assistant" className="underline">Test an idea</Link>. The first one on an instrument sets its newest days aside.</Empty>}
      <div className="space-y-4">
        {list.map((x) => <Instrument key={x.key} userId={userId} x={x} />)}
      </div>
    </>
  );
}

function Instrument({ userId, x }: { userId: string; x: SeenInstrument }) {
  const at = (d: string) => (100 * (Date.parse(d) - Date.parse(x.from))) / (Date.parse(x.to) + 86_400_000 - Date.parse(x.from));
  const next = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);
  return (
    <section className="rounded-[var(--r-pane)] border border-line bg-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line px-4 py-3">
        <h2 className="text-title font-semibold">{instrumentName(x.key)}</h2>
        <span className={`text-label font-medium ${x.left.length ? "text-gain" : "text-caution"}`}>{x.left.length ? `held back from ${niceDay(x.from)}` : "used up"}{x.shared && <span className="font-normal text-mute">, shared with the other Indian indices</span>}</span>
      </div>
      <div className="px-4 py-3">
      <div className="relative my-1 h-5 overflow-hidden rounded-[4px] bg-line-strong/50" role="img" aria-label={x.left.length ? `Unseen: ${x.left.map((s) => `${niceDay(s.first)} to ${niceDay(s.last)}`).join("; ")}` : "Every held back day has been seen"}>
        {x.left.map((s) => <span key={s.first} className="absolute inset-y-0 bg-accent" style={{ left: `${at(s.first)}%`, width: `${Math.max(0.4, at(next(s.last)) - at(s.first))}%` }} />)}
      </div>
      <div className="num flex justify-between text-label text-mute"><span>{niceDay(x.from)}</span><span className="flex gap-4"><span><i aria-hidden className="mr-1.5 inline-block size-2.5 rounded-[2px] bg-accent" />unseen</span><span><i aria-hidden className="mr-1.5 inline-block size-2.5 rounded-[2px] bg-line-strong/50" />seen</span></span><span>{niceDay(x.to)}</span></div>
      {x.left.length === 0 ? <p className="mt-2 text-body">Every held back day has been seen.</p> : (
        <ul className="mt-2 space-y-0.5 text-body">
          {x.left.map((s, i) => (
            <li key={s.first}>
              <span aria-hidden className="mr-2 inline-block size-2.5 rounded-[2px] bg-accent" />
              <span className="num">{niceDay(s.first)} to {niceDay(s.last)}</span>, unseen
              <Suspense fallback=""><Count userId={userId} x={x} at={i} /></Suspense>
            </li>
          ))}
        </ul>
      )}
      {x.seen.length > 0 && <details className="mt-2" open={x.seen.length <= 6}>
        <summary className="cursor-pointer text-body">Seen by {x.seen.length} {x.seen.length === 1 ? "run or study" : "runs and studies"}</summary>
        <SeenRows rows={x.seen} />
      </details>}
      {x.earlier > 0 && <p className="hint mt-1">{x.earlier} more {x.earlier === 1 ? "run" : "runs"} read only the days before the split.</p>}
      </div>
    </section>
  );
}

/** The engine counts the trading days, which can take a few seconds, so the page does not wait for it. */
async function Count({ userId, x, at }: { userId: string; x: SeenInstrument; at: number }) {
  const n = await tradingDays(userId, x);
  return n?.[at] === undefined ? null : <span className="num">{n[at] ? `, ${n[at]} trading days` : ", no prices stored yet"}</span>;
}
