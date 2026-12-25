"use client";

import { useMemo, useState } from "react";
import { HeldBack } from "./HeldBackNote";
import { hasLive, More } from "./More";
import type { PriceMonteCarlo } from "@/lib/engine";
import { day, shareAbove } from "@/lib/live/garch";
import { decimals, ticks } from "@/lib/ticks";
import { Bars3D, type Bars } from "../Bars3D";
import { useWidth } from "../Box3D";
import { ErrorNote, Metrics, Note, Verdict } from "../ui";
import { Choice } from "./GarchPanel";
import { Key } from "./GarchPlots";
import { price } from "./PriceChart";
import { useSeries } from "./useSeries";

const WHAT: Record<string, string> = {
  normal: "Each day is drawn from a bell curve with the swing size of the last 250 days.",
  bootstrap: "Each day is one real past day, picked at random. Big real moves stay in.",
  block: "Real days are picked five in a row, so calm spells and high volatility spells stay together.",
  garch: "Swing size starts from today's GARCH forecast and changes along each path. Each shock is a real past one.",
};
const BOX = { lx: 0.95, ly: 0.72, tall: 0.66 }, START = { turn: 322, tilt: 28 };
const pct = (v: number) => (v > 0 && v < 0.01 ? "under 1%" : v < 1 && v > 0.99 ? "over 99%" : `${Math.round(100 * v)}%`);

type Method = PriceMonteCarlo["methods"][number];

/** Monte Carlo on stored daily closes. It needs no live connection, and is folded away where the tab has a live one. */
export function PriceSimulation({ market, symbol }: { market: string; symbol: string }) {
  const stored = <StoredSimulation market={market} symbol={symbol} />;
  return hasLive(market, symbol) ? <More label="Monte Carlo from stored days">{stored}</More> : stored;
}

function StoredSimulation({ market, symbol }: { market: string; symbol: string }) {
  const [horizon, setHorizon] = useState(20);
  const [method, setMethod] = useState("garch");
  const { data, error } = useSeries<PriceMonteCarlo>("/api/markets/montecarlo?" + new URLSearchParams({ market, symbol, horizon: String(horizon) }));
  const shown = data?.methods.find((m) => m.key === method) ?? data?.methods.at(-1);
  return (
    <section className="space-y-8" aria-label="Monte Carlo from past days">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <div className="flex items-center gap-2 text-label text-dim">Days ahead<Choice label="Days ahead" options={[[1, "1"], [5, "5"], [10, "10"], [20, "20"]] as const} value={horizon} onChange={setHorizon} /></div>
        {data && shown && <div className="flex flex-wrap items-center gap-2 text-label text-dim">Each day is drawn from<Choice label="How each day is drawn" options={data.methods.map((m) => [m.key, m.name] as const)} value={shown.key} onChange={setMethod} /></div>}
      </div>
      {error ? <ErrorNote>{error}</ErrorNote> : data && shown ? <Drawn data={data} m={shown} /> : <p className="hint" role="status">Simulating 10,000 paths from past days.</p>}
    </section>
  );
}

function Drawn({ data, m }: { data: PriceMonteCarlo; m: Method }) {
  const H = data.horizon, when = H === 1 ? "next session" : `next ${H} sessions`;
  const q = (p: number) => m.quantiles.end[p];
  const [ask, setAsk] = useState(""), wanted = Number(ask) > 0 ? Number(ask) : q(75);
  const up = wanted >= data.close, above = shareAbove(m.quantiles.end, wanted);
  const touch = up ? shareAbove(m.quantiles.high, wanted) : 1 - shareAbove(m.quantiles.low, wanted);
  const mids = useMemo(() => data.edges.slice(1).map((e, i) => (e + data.edges[i]) / 2), [data.edges]);
  const bars = useMemo<Bars>(() => ({ values: m.density.map((d) => d.map((n) => (n ? (100 * n) / data.paths : null))), colors: ["loss", "gain"], tone: (_, j) => (mids[j] >= data.close ? 1 : 0) }), [m, data, mids]);
  return <>
    <div className="space-y-4">
      <HeldBack last={data.last} from={data.locked_from} />
      <Verdict bad={false}>Half of the simulated paths end between {price(q(25))} and {price(q(75))} after the {when}.</Verdict>
      <Metrics items={[
        { label: "9 in 10 paths end between", value: `${price(q(5))} to ${price(q(95))}`, note: `${((100 * q(5)) / data.close - 100).toFixed(1)}% to +${((100 * q(95)) / data.close - 100).toFixed(1)}%` },
        { label: "Highest close on the way", value: price(m.highest), note: "1 path in 20 goes higher" },
        { label: "Lowest close on the way", value: price(m.lowest), note: "1 path in 20 goes lower" },
        { label: "Bad ending, 1 in 20", value: `${((100 * q(5)) / data.close - 100).toFixed(1)}%`, note: "Value at risk to the last day" },
        { label: "Past check", value: m.checked.of ? `${m.checked.inside} of ${m.checked.of}` : "Not enough days", note: "Real closes inside the middle 8 in 10. About 8 in 10 is right." },
      ]} />
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">Simulated price paths</h2>
      <Key items={[{ color: "text-text", line: true, name: "Real closes" }, { color: "text-gain", line: true, name: "Paths that end higher" }, { color: "text-loss", line: true, name: "Paths that end lower" }]} />
      <Paths data={data} m={m} />
      <Note>{m.sample.length} of the {data.paths.toLocaleString("en-US")} paths are drawn after the real closes. The bars on the right count where all of them end. {WHAT[m.key]} Past drift is taken out, so the middle stays near the last close on purpose: this shows how far, not which way.</Note>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">How the outcomes spread out, day by day</h2>
      <Key items={[{ color: "text-gain", name: "Above the last close" }, { color: "text-loss", name: "Below it" }]} />
      <Bars3D title="Share of simulated paths at each price on each day ahead" bars={bars} size={BOX} start={START} names={["Days ahead", "Price", "Share of paths"]} unit="%"
        xTicks={m.density.flatMap((_, k) => (k === 0 || (k + 1) % Math.max(1, Math.round(H / 4)) === 0 ? [{ k, text: String(k + 1) }] : []))}
        yTicks={mids.flatMap((p, k) => (k % 8 === 4 ? [{ k, text: Math.round(p) >= 100 ? Math.round(p).toLocaleString("en-US") : p.toPrecision(3) }] : []))}
        read={(i, j) => `Day ${i + 1}: ${((100 * m.density[i][j]) / data.paths).toFixed(1)}% of paths are between ${price(data.edges[j])} and ${price(data.edges[j + 1])}.`}
        hint="Point at a bar to read it. Drag to turn it." />
      <Note>Each row of bars is one day ahead. On the first day nearly every path is close to the last price, so the row is tall and thin. Later rows are lower and wider because more can happen. The end bars also hold every path beyond the edge.</Note>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">What is the chance of a price?</h2>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
        <label className="field">Price to check
          <input className="input num !w-40" type="number" min="0" step="any" placeholder={q(75).toPrecision(6)} value={ask} onChange={(e) => setAsk(e.target.value)} />
        </label>
        <p className="text-title [&_b]:font-mono [&_b]:tabular-nums" role="status"><b>{pct(up ? above : 1 - above)}</b> end {up ? "above" : "below"} {price(wanted)}, and <b>{pct(touch)}</b> close {up ? "above" : "below"} it at least once on the way.</p>
      </div>
      <Note>These are shares of simulated paths, not promises. Closes only: a price can also be touched inside a day. News ahead is not in it.</Note>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">The {data.methods.length} methods side by side</h2>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Method</th><th className="text-right">9 in 10 close between</th><th className="text-right">Highest close on the way, 1 in 20</th><th className="text-right">Lowest close on the way, 1 in 20</th><th className="text-right">Past check of the 8 in 10 band</th></tr></thead>
          <tbody>
            {data.methods.map((k) => (
              <tr key={k.key}>
                <td className={k.key === m.key ? "font-semibold" : ""}>{k.name}</td>
                <td className="num text-right font-semibold">{price(k.end.p5)} to {price(k.end.p95)}</td>
                <td className="num text-right">{price(k.highest)}</td>
                <td className="num text-right">{price(k.lowest)}</td>
                <td className="num text-right">{k.checked.of ? `${k.checked.inside} of ${k.checked.of}` : "Not enough"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint max-w-[90ch]">
        From {data.returns} daily moves, {day(data.first)} to {day(data.last)}, last close {price(data.close)}.{data.locked_from ? ` It stops there because days from ${day(data.locked_from)} are held back for a final test.` : ""} The past check redoes each method from earlier starting days, using only the days before them.
        {data.garch_needs ? ` GARCH is left out because it needs ${data.garch_needs} daily moves.` : ""} To replay a strategy&apos;s own trades in this way, open one of your runs under Research.
      </p>
    </div>
  </>;
}

const FOOT = 26, TOP = 10, SIDE = 76;

/** The real closes, then many simulated ones, then a count of where every path ends. */
function Paths({ data, m }: { data: PriceMonteCarlo; m: Method }) {
  const [ref, W] = useWidth(), height = Math.round(Math.max(300, Math.min(460, W * 0.42)));
  const { history, edges, close } = data, back = history.length - 1, H = data.horizon, narrow = W < 560;
  const pile = narrow ? 56 : 120, wide = W - SIDE - pile - 14;
  // The real part keeps two fifths of the width, whatever the horizon.
  const split = wide * (H < 5 ? 0.6 : 0.4), x = (k: number) => (k <= 0 ? split * (1 + k / back) : split + ((wide - split) * k) / H);
  const all = [...history, ...m.sample.flat(), m.end.p5, m.end.p95], low = Math.min(...all), high = Math.max(...all), pad = (high - low) * 0.03 || 1;
  const y = (v: number) => TOP + ((height - TOP - FOOT) * (high + pad - v)) / (high - low + 2 * pad);
  const path = (v: number[], from: number) => v.map((p, k) => `${k ? "L" : "M"}${x(from + k).toFixed(1)},${y(p).toFixed(1)}`).join("");
  const drawn = useMemo(() => [0, 1].map((side) => m.sample.filter((s) => Number(s[s.length - 1] >= close) === side)), [m, close]);
  const last = m.density[H - 1], most = Math.max(...last), levels = ticks(low, high, 5), places = levels.length > 1 ? decimals(levels[1] - levels[0]) : 2;
  const clamp = (v: number) => Math.max(TOP, Math.min(height - FOOT, y(v)));
  return (
    <div ref={ref} className="min-w-0">
      <svg width="100%" height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label="Real closes followed by simulated price paths">
        {levels.map((v) => <g key={v}><line x2={W - SIDE} y1={y(v)} y2={y(v)} className="stroke-line [stroke-dasharray:2_3]" /><text x={W - SIDE + 8} y={y(v) + 4} className="num fill-dim text-caption">{v.toLocaleString("en-US", { minimumFractionDigits: places, maximumFractionDigits: places })}</text></g>)}
        {drawn.map((set, side) => <path key={side} d={set.map((s) => path([close, ...s], 0)).join("")} fill="none" className={side ? "stroke-gain" : "stroke-loss"} strokeOpacity={narrow ? 0.3 : 0.38} strokeWidth="1" />)}
        <path d={path(history, -back)} fill="none" className="stroke-text" strokeWidth="2.5" strokeLinejoin="round" />
        <line x1={split} x2={split} y1={TOP} y2={height - FOOT} className="stroke-line-strong" strokeDasharray="4 4" />
        <line x1={split} x2={wide + 14 + pile} y1={y(close)} y2={y(close)} className="stroke-text" strokeDasharray="2 4" />
        {last.map((n, k) => { const a = clamp(edges[k + 1]), b = clamp(edges[k]); return n > 0 && b - a > 0.5 && <rect key={k} x={wide + 14} width={(pile * n) / most} y={a + 0.5} height={Math.max(0.5, b - a - 1)} className={(edges[k] + edges[k + 1]) / 2 >= close ? "fill-gain" : "fill-loss"} opacity="0.85" />; })}
        <g className="fill-dim text-caption">
          <text x="0" y={height - 7}>{narrow ? `${back} back` : `${back} sessions back`}</text>
          <text x={split} y={height - 7} textAnchor="middle">Last close</text>
          <text x={wide} y={height - 7} textAnchor="end">{H === 1 ? "Next" : `${H} ahead`}</text>
          {!narrow && <text x={wide + 14} y={height - 7}>Where they end</text>}
        </g>
      </svg>
    </div>
  );
}
