"use client";

import { useState } from "react";
import Link from "next/link";
import type { Currency, DeskSource, Health, Monitor } from "@/lib/propDesk";
import { cash, currencyFor } from "@/lib/propDesk";
import { num, pct01 } from "@/lib/format";
import { Kpi } from "./ui";

export function Status({ value }: { value: Health }) {
  const tone = { normal: "text-gain", warning: "text-caution", critical: "text-loss" };
  return <span className={`font-medium capitalize ${tone[value]}`}>{value}</span>;
}

function Cone({ data, currency }: { data: Monitor; currency: Currency }) {
  const [index, setIndex] = useState<number | null>(null);
  const { curve } = data;
  const values = curve.flatMap(p => [p.value, ...p.bands]);
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);
  const x = (i: number) => (i + 1) * 1000 / curve.length;
  const y = (v: number) => 210 - 200 * (v - low) / (high - low || 1);
  const line = (k: number) => [`0,${y(0)}`, ...curve.map((p, i) => `${x(i)},${y(k < 0 ? p.value : p.bands[k])}`)];
  const area = (a: number, b: number) => [...line(a), ...line(b).reverse()].join(" ");
  const i = Math.min(index ?? curve.length - 1, curve.length - 1);
  const point = curve[i];
  const fmt = (v: number) => cash(currency, v);
  return (
    <div className="panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Last {curve.length} trades · cumulative P&amp;L</h3>
        <div className="hint flex items-center gap-2">
          <span className="h-px w-4 bg-text" /> Observed
          <span className="w-4 border-t border-dashed border-dim" /> Median
          <span className="size-3 bg-accent/30" /> 25–75%
          <span className="size-3 bg-accent/15" /> 5–95%
        </div>
      </div>
      <div className="mt-5 flex gap-3">
        <div className="num flex flex-col justify-between py-1 text-xs text-mute"><span>{fmt(high)}</span><span>{fmt(low)}</span></div>
        <svg className="h-48 min-w-0 flex-1 overflow-visible" viewBox="0 0 1000 220" preserveAspectRatio="none"
          role="img" aria-label="Observed net P&L against simulated backtest ranges"
          onPointerMove={e => {
            const box = e.currentTarget.getBoundingClientRect();
            setIndex(Math.max(0, Math.round((e.clientX - box.left) / box.width * curve.length) - 1));
          }}>
          <line x2="1000" y1={y(0)} y2={y(0)} className="stroke-line-strong" />
          <polygon points={area(0, 4)} className="fill-accent/15" />
          <polygon points={area(1, 3)} className="fill-accent/20" />
          <polyline points={line(2).join(" ")} fill="none" className="stroke-dim" strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
          <polyline points={line(-1).join(" ")} fill="none" className="stroke-text" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <line x1={x(i)} x2={x(i)} y2="220" className="stroke-mute" vectorEffect="non-scaling-stroke" />
          <circle cx={x(i)} cy={y(point.value)} r="4" className="fill-text" />
        </svg>
      </div>
      <input type="range" className="mt-2 w-full accent-text" aria-label="Inspect trade" min="0" max={curve.length - 1}
        value={i} onChange={e => setIndex(Number(e.target.value))} />
      <div className="num mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[14.5px]">
        <span>{point.day} · #{data.observed - curve.length + i + 1}</span><span>Observed {fmt(point.value)}</span>
        <span>Median {fmt(point.bands[2])}</span><span>5–95% {fmt(point.bands[0])} to {fmt(point.bands[4])}</span>
      </div>
      <p className="hint mt-2">Both lines start at zero for this window. Shading shows pointwise percentiles across {num(data.paths, 0)} simulated paths.</p>
    </div>
  );
}

export function StrategyHealth({ data, source, replay }: { data: Monitor; source: DeskSource; replay: boolean }) {
  const [metric, setMetric] = useState<"pnl" | "drawdown">("pnl");
  const currency = currencyFor(source.market);
  const fmt = (v: number | null) => cash(currency, v);
  return (
    <section className="min-w-0 space-y-4" aria-label="Strategy analysis">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{source.name} · <Status value={data.status} /></h2>
          <p className="hint">{replay ? "Historical replay" : `${source.forwardSnapshot?.source} · ${source.forwardSnapshot?.mode} export`} · {data.start} to {data.curve.at(-1)?.day} · {currency}</p>
        </div>
        <Link className="btn" href={`/app/strategies/${source.id}`}>Review strategy</Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Net P&L" value={fmt(data.net)} note={`${data.observed} monitored trades`} />
        <Kpi label="Current drawdown" value={fmt(data.depth)} note={`Deepest ${fmt(data.worst)}`} />
        <Kpi label="Warning level" value={fmt(data.warning)} note="95th percentile · 10 trades" />
        <Kpi label="Critical level" value={fmt(data.critical)} note="95th percentile · 100 trades" />
      </div>
      <p className="hint">
        {data.observed < 10 && "Fewer than 10 trades observed. "}
        Drawdown measures the drop from the highest balance since monitoring began, including the opening balance.
        The highest alert stays active until depth falls to {fmt(data.warning / 2)} or less. Review the fills and rules before changing size.
      </p>
      <Cone data={data} currency={currency} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Backtest comparison</h3>
        <div className="flex gap-1">
          {(["pnl", "drawdown"] as const).map(k => <button key={k} aria-pressed={metric === k} className={metric === k ? "btn" : "btn-ghost"} onClick={() => setMetric(k)}>
            {k === "pnl" ? "Rolling P&L" : "Drawdown"}
          </button>)}
        </div>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Trades</th>{["5th", "Median", "95th", "Observed", "Percentile"].map(h => <th className="text-right" key={h}>{h}</th>)}</tr></thead>
          <tbody>{data.windows.map(w => {
            const b = w[metric];
            return <tr key={w.n}><td>{w.n}</td><td className="num">{fmt(b.low)}</td><td className="num">{fmt(b.median)}</td>
              <td className="num">{fmt(b.high)}</td><td className="num">{fmt(b.actual)}</td><td className="num">{pct01(b.rank)}</td></tr>;
          })}</tbody>
        </table>
      </div>
      <p className="hint">
        {metric === "pnl" ? "Observed P&L uses the most recent complete window of each length." : "Each row compares today’s full drawdown with simulated maximum depth over that many trades. Higher percentiles mean deeper losses."}
        {" "}{data.draws.toLocaleString("en-US")} independent samples with replacement from {data.training} trades through {data.through}, seed {data.seed}.
        Clusters of losses can be worse than these estimates. A flag alone cannot establish whether an edge has disappeared.
      </p>
      <details className="panel">
        <summary className="cursor-pointer font-medium">Status changes · {data.changes}</summary>
        <p className="hint mt-2">Latest 20 changes, reconstructed from the monitored trades.</p>
        {data.events.map(e => <div className="mt-3 flex flex-wrap justify-between gap-2 border-t border-line pt-3" key={e.trade}>
          <span className="num">{e.day} · #{e.trade}</span><Status value={e.status} /><span className="num">{fmt(e.depth)}</span>
        </div>)}
      </details>
    </section>
  );
}
