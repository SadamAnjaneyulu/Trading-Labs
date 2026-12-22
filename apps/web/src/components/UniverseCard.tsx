"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { SURVIVORS_NOTE, type UniverseMetrics, type UniverseRow, type UniverseView } from "@/lib/research/universeTypes";

const n = (v: number | null | undefined, d = 2) => (v == null ? "n/a" : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
const COLS = ["Trades", "Win rate %", "Profit factor", "Sharpe", "Return %", "Max drawdown %", "Trades a day"];
const cells = (m: UniverseMetrics | null) =>
  m ? [m.total_trades.toLocaleString("en-US"), n(m.win_rate, 1), m.profit_factor_infinite ? "inf" : n(m.profit_factor), n(m.sharpe), n(m.return_pct), n(m.max_drawdown_pct), n(m.trades_per_day, m.stocks > 1 ? 1 : 2)]
    : COLS.map(() => "n/a");
const SHOWN = 50;

function Table({ head, rows }: { head: string; rows: { key: string; name: string; period: string; m: UniverseMetrics | null }[] }) {
  return (
    <div className="mt-2 max-h-[30rem] overflow-auto rounded-lg border border-line">
      <table className="w-full whitespace-nowrap text-[14px]">
        <thead className="sticky top-0 bg-raise text-left">
          <tr>{[head, "Period", ...COLS].map((c) => <th key={c} className="px-3 py-2 font-semibold">{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-line">
              <td className="px-3 py-1.5">{r.name}</td>
              <td className="px-3 py-1.5 text-dim">{r.period}</td>
              {cells(r.m).map((v, i) => <td key={i} className="px-3 py-1.5 tabular-nums">{v}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const both = (name: string, x: { in_sample: UniverseMetrics | null; out_of_sample: UniverseMetrics | null }) => [
  { key: `${name}-in`, name, period: "In sample", m: x.in_sample },
  { key: `${name}-out`, name, period: "Held back", m: x.out_of_sample },
];

function Stocks({ rows }: { rows: UniverseRow[] }) {
  const [q, setQ] = useState("");
  const found = useMemo(() => {
    const want = q.trim().toLowerCase();
    return want ? rows.filter((r) => r.symbol.toLowerCase().includes(want) || r.sector.toLowerCase().includes(want)) : rows;
  }, [q, rows]);
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-[14.5px] text-dim">Every stock ({rows.length})</summary>
      <p className="mt-2 text-[14px] text-dim">With this many stocks some look good by luck. A stock picked from this table is not proof of an edge.</p>
      <input className="input mt-2 w-full max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a stock or sector" aria-label="Search a stock or sector" />
      <Table head="Stock" rows={found.slice(0, SHOWN).flatMap((r) => both(r.symbol, r))} />
      {found.length > SHOWN && <p className="mt-1 text-[14px] text-dim">Showing {SHOWN} of {found.length}, in name order. Search to see others.</p>}
    </details>
  );
}

export function UniverseCard({ r }: { r: UniverseView }) {
  const h = r.head;
  if (!h)
    return (
      <div className="mt-3 rounded-lg border border-line p-3 text-[14.5px]">
        <p className="font-semibold">All stocks test</p>
        <p className="mt-1 text-dim">{r.state ?? "Started."}</p>
        <Link href={`/app/runs/${r.id}`} className="mt-1 inline-block underline">Open progress and result</Link>
      </div>
    );
  const all = both("All stocks", h.pooled);
  const before = (m: UniverseMetrics | null) => (m ? `${n(m.before_costs_return_pct)}% before costs, ${m.stocks_up ?? 0} of ${m.stocks} stocks made money` : "no data");
  return (
    <div className="mt-3">
      <p className="text-[14.5px] text-dim">
        {h.stored_stocks} stored stocks. In sample from {h.first} up to {h.cut}. Held back from {h.cut} to {h.end}. {h.rule.range_minutes} minute range, {h.rule.bar_minutes} minute close, target {h.rule.target_r} times the stop, {h.rule.fee_pct}% charges and {h.rule.slippage_pct}% slippage on each fill.
      </p>
      {r.rereads && <p className="mt-2 text-[14.5px] font-semibold text-caution">The held back days were already read by an earlier all stocks test, so they are not independent evidence.</p>}
      <Table head="Group" rows={all} />
      <p className="mt-1 text-[14px] text-dim">In sample: {before(h.pooled.in_sample)}. Held back: {before(h.pooled.out_of_sample)}. Deflated Sharpe in sample {n(h.pooled.in_sample?.dsr, 3)} with {h.n_trials} {h.n_trials === 1 ? "try" : "tries"}.</p>
      <h3 className="mt-4 text-[15px] font-semibold">By sector</h3>
      <Table head="Sector" rows={h.sectors.flatMap((s) => both(s.sector, s))} />
      {r.rows && <Stocks rows={r.rows} />}
      <p className="mt-3 text-[14px] text-dim">
        {SURVIVORS_NOTE} Return is the average stock&apos;s total with the same amount on every trade, without compounding. Drawdown is measured at each day&apos;s close. Sectors: {h.sector_source}. {h.skipped_days.toLocaleString("en-US")} stock days had no trade in the first {h.rule.bar_minutes} minutes and were left out.
        {h.failed.length > 0 && ` ${h.failed.length} stocks could not be read: ${h.failed.slice(0, 5).map((f) => f.symbol).join(", ")}.`}
      </p>
    </div>
  );
}
