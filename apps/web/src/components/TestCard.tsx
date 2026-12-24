"use client";

import type { Card } from "@/lib/card";

/** What a test will do, before it runs. */
export function TestCard({ card, busy, onRun }: { card: Card; busy: boolean; onRun: () => void }) {
  return (
    <div className="mt-2 rounded-[6px] border border-line-strong px-3 py-3">
      <dl className="flex flex-col gap-2 text-[14.5px]">
        {card.rows.map((r) => (
          <div key={r.label}>
            <dt className="text-[13px] text-mute">{r.label} <span className={r.from.startsWith("filled") || r.from === "default" ? "text-loss" : ""}>({r.from})</span></dt>
            <dd className="break-words">{r.value}</dd>
          </div>
        ))}
      </dl>
      {card.code && (
        <details className="mt-3">
          <summary className="cursor-pointer text-[14.5px]">Show the AI&apos;s code</summary>
          <pre className="mt-2 max-h-72 overflow-auto rounded-[6px] border border-line p-2 text-[13px]">{card.code}</pre>
        </details>
      )}
      {card.notTested.length > 0 && (
        <div className="mt-3 rounded-[6px] border border-loss px-3 py-2 text-[14.5px] text-loss">
          <p className="font-medium">Check before you run:</p>
          <ul className="list-disc pl-5">{card.notTested.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      <button type="button" onClick={onRun} disabled={busy} className="btn-primary btn-sm mt-3">
        {card.notTested.length ? "Run anyway" : "Run this test"}
      </button>
    </div>
  );
}
