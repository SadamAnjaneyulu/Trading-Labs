"use client";

import { useState } from "react";
import { rollingMean } from "@/lib/rolling";
import { LinePlot } from "./Plots";

const WINDOWS = [30, 50, 100];

/** The average trade result over the last N trades, so an edge that fades shows. Needs two full windows. */
export function EdgeOverTime({ trades }: { trades: { exit_ts: string; pnl: number }[] }) {
  const [picked, setPicked] = useState(WINDOWS[0]);
  const fits = WINDOWS.filter((n) => trades.length >= 2 * n);
  if (!fits.length) return <p className="hint">Average trade over time needs at least {2 * WINDOWS[0]} trades; this test has {trades.length}.</p>;
  const size = fits.includes(picked) ? picked : fits[0];
  const r = rollingMean(trades.map((t) => t.pnl), size);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-[14.5px] text-dim">
        Trades in each average
        {fits.map((n) => <button key={n} type="button" aria-pressed={n === size} className={`chip ${n === size ? "text-text font-semibold" : ""}`} onClick={() => setPicked(n)}>{n}</button>)}
      </div>
      <LinePlot title="Average trade over time, after costs" labels={trades.slice(size - 1).map((t) => t.exit_ts.slice(0, 10))} values={r.mean} band={{ low: r.low, high: r.high }}
        hint={`Each point is the average of the ${size} trades ending there. The shaded band is where that stretch's true average likely lies (95 in 100, taking trades as independent). Band above zero: that stretch made money beyond chance. Band across zero: it cannot be told from no edge. A line that drifts down and stays down is an edge fading.`} />
    </div>
  );
}
