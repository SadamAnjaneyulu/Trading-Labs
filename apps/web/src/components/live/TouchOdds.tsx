"use client";

import { useState } from "react";
import type { TouchRow } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { touchPoints } from "@/lib/live/touch";
import { CHECKED } from "./NewerDays";

const HORIZONS = ["within 60 minutes", "by 15:30"] as const;
const points = (x: number) => Math.round(x).toLocaleString("en-IN");

/** The odds of touching a level from a few clock times. These times are the only ones that were tested. */
export function TouchOdds({ rows, open }: { rows: TouchRow[]; open: number }) {
  const times = [...new Set(rows.map((r) => r.at))];
  const [picked, pick] = useState(times[0]);
  const at = times.includes(picked) ? picked : times[0];
  return (
    <section className="space-y-3 border-t border-line-soft pt-4" aria-label="Chance of touching a level">
      <h4 className="text-[18px] font-semibold">Chance of touching a level</h4>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[14.5px] text-dim">From</span>
        <div role="group" aria-label="From what time" className="flex w-fit flex-wrap rounded-[var(--r-ctl)] border border-line-strong p-0.5">
          {times.map((t) => <button key={t} type="button" aria-pressed={t === at} onClick={() => pick(t)}
            className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${t === at ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{t}</button>)}
        </div>
      </div>
      {HORIZONS.map((h) => (
        <div key={h} className="table-wrap">
          <table className="table">
            <thead><tr><th>Distance, {h}</th><th className="text-right">Touched above</th><th className="text-right">Touched below</th></tr></thead>
            <tbody>
              {rows.filter((r) => r.horizon === h && r.at === at).map((r) => {
                const p = touchPoints(r.move, open);
                return (
                  <tr key={r.k}>
                    <td className="num">+{points(p.up)} / −{points(p.down)} points</td>
                    <td className="num text-right font-semibold">{pct01(r.up / r.of, 0)}</td>
                    <td className="num text-right font-semibold">{pct01(r.down / r.of, 0)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      <p className="hint max-w-[90ch]">
        Measure the points from Nifty&apos;s price at {at}. They are sized from today&apos;s open, so they are approximate.
        Each chance is the share of {rows[0]?.of ?? 0} past days that went that far from the same time, with distances scaled to each day&apos;s own forecast.
        It says how far, not which way. It passed a test on 2021 to 14 Nov 2024, where its worst group of similar chances was 4.5 percentage points off what happened.
        It also held on newer days ({CHECKED}), where no group was more than 3.6 points off.
      </p>
    </section>
  );
}
