"use client";

import { assemble, closedBy } from "@/lib/live/assemble";
import { TIMEFRAMES, tfName, tfShort, type ChartVenue } from "@/lib/live/candles";
import type { ChartStyle } from "@/lib/live/layouts";
import { minute } from "@/lib/live/session";
import type { SessionBar } from "@/lib/live/sessionBars";
import type { Indicators } from "./chartMenus";
import { PriceChart, type Level } from "./PriceChart";
import { useMarketData, type BarsResult } from "./useMarketData";

/** Another chart of the same instrument on its own timeframe, beside the main one. */
export function SplitChart({ venue, query, tf, setTf, name, today, contract, futureToday, streamed, now, late, stored, paused, style, indicators, drawKey, levels, end }: {
  venue: ChartVenue; query: string; tf: number; setTf: (tf: number) => void; name: string; today: SessionBar[];
  /** The query of the future that lends an index its volume, and its bars today. */ contract: string; futureToday?: SessionBar[];
  streamed?: { price: number; at: number }; now: number; late: number; stored: boolean; paused: boolean;
  style: ChartStyle; indicators: Indicators; drawKey: string; levels: Level[];
  /** Set while replaying: nothing that closed after this moment is shown. */ end?: number;
}) {
  const history = useMarketData<BarsResult>(`/api/live/history?${query}&tf=${tf}`, 0, paused);
  const tail = useMarketData<BarsResult>(venue === "crypto" ? `/api/live/history?${query}&tf=${tf}&tail=1` : "", 10_000, paused);
  const future = useMarketData<BarsResult>(contract && tf < 1440 ? `/api/live/history?${contract}&tf=${tf}` : "", 0, paused);
  const made = assemble({
    venue, tf, today, history: history.data?.bars ?? [], tail: venue === "crypto" ? tail.data?.bars : undefined,
    futureToday: contract && tf < 1440 ? futureToday : undefined, futureBefore: contract && tf < 1440 ? future.data?.bars : undefined,
    streamed, now, late, stored,
  });
  const bars = end == null ? made.drawn : closedBy(made.drawn, end, tf, venue);
  const fine = end == null ? made.fine : made.fine.filter((b) => b.at < end);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {bars.length === 0 ? <p className="hint rounded-[var(--r-pane)] border border-line bg-panel p-3">{history.error || (history.data ? "No bars to show at this timeframe yet." : "Reading past bars.")}</p>
        : <PriceChart compact bars={bars} fine={fine} style={style} tf={tf} venue={venue} mirror={drawKey} levels={levels}
          live={!stored && end == null} fit={`${query}:${tf}:${history.data ? "all" : "day"}:${end == null ? "live" : "replay"}`}
          label={`${name}, ${tfName(tf)} chart`} indicators={indicators}
          controls={<label className="flex items-center gap-2 text-label text-dim"><span className="font-semibold text-text">{name}</span>
            <select aria-label="Timeframe of this chart" className="input num !h-9 !w-auto !py-0 text-label" value={tf} onChange={(e) => setTf(Number(e.target.value))}>
              {TIMEFRAMES.map((m) => <option key={m} value={m}>{tfShort(m)}</option>)}
            </select></label>} />}
      {history.error && bars.length > 0 && <p className="hint">Earlier bars did not load: {history.error}</p>}
    </div>
  );
}

/** The bars of a second instrument, for drawing its line over the main chart. */
export function useCompare(query: string, venue: ChartVenue, tf: number, paused: boolean, stored: boolean) {
  const on = !!query;
  const history = useMarketData<BarsResult>(on ? `/api/live/history?${query}&tf=${tf}` : "", 0, paused);
  const newest = useMarketData<BarsResult>(!on || stored ? "" : venue === "crypto" ? `/api/live/history?${query}&tf=${tf}&tail=1` : `/api/live/bars?${query}`, minute, paused);
  if (!on) return { bars: [] as SessionBar[], error: undefined };
  const made = assemble({
    venue, tf, now: 0, history: history.data?.bars ?? [],
    today: venue === "crypto" ? [] : newest.data?.bars ?? [], tail: venue === "crypto" ? newest.data?.bars : undefined,
  });
  return { bars: made.drawn, error: history.error || newest.error };
}
