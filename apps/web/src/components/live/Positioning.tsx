"use client";

import { useState } from "react";
import { ACTION, changes, gammaShare, levels, nearShare, totals, type Change, type Level } from "@/lib/live/positioning";
import type { AnalyzedSlice } from "@/lib/live/types";
import { atTheMoney } from "@/lib/live/view";
import { Note } from "../ui";

const AROUND = 10; // strikes each side of the money in the plots
const whole = (v: number) => Math.round(v).toLocaleString("en-IN");
const signedWhole = (v: number) => (v > 0 ? "+" : "") + whole(v);
const at = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: 2 });
const away = (v: number) => `${Math.abs(v * 100).toFixed(1)}% ${v >= 0 ? "above" : "below"}`;

type Bar = { strike: number; values: { v: number; label: string; className: string }[] };

/** Bars by strike, from a zero line in the middle when any value is negative. */
function Bars({ title, rows }: { title: string; rows: Bar[] }) {
  const all = rows.flatMap((r) => r.values.map((x) => x.v));
  const top = Math.max(...all.map(Math.abs), 0), below = all.some((v) => v < 0);
  if (!rows.length || !top) return <p className="hint">{title}: nothing to draw yet.</p>;
  const zero = below ? 50 : 100;
  return (
    <figure className="min-w-0 space-y-1">
      <figcaption className="font-medium">{title}</figcaption>
      <svg viewBox={`0 0 ${rows.length * 10} 100`} preserveAspectRatio="none" className="h-36 w-full bg-desk" role="img" aria-label={title}>
        <line x2={rows.length * 10} y1={zero} y2={zero} className="stroke-line-strong" vectorEffect="non-scaling-stroke" />
        {rows.map((r, i) => r.values.map((x, j) => {
          const width = 8 / r.values.length, height = (Math.abs(x.v) / top) * (below ? 50 : 100);
          return <rect key={`${r.strike}-${j}`} x={i * 10 + 1 + j * width} width={width} y={x.v >= 0 ? zero - height : zero} height={height} className={x.className}><title>{`${at(r.strike)} ${x.label}`}</title></rect>;
        }))}
      </svg>
      <div className="num flex justify-between text-xs text-mute"><span>{at(rows[0].strike)}</span><span>{at(rows[Math.floor(rows.length / 2)].strike)}</span><span>{at(rows.at(-1)!.strike)}</span></div>
    </figure>
  );
}

function LevelTable({ title, rows }: { title: string; rows: Level[] }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>{title}</th><th className="text-right">From the price</th><th className="text-right">Open</th><th className="text-right">Change today</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.strike}><td className="num font-semibold">{at(r.strike)}</td><td className="num text-right">{away(r.away)}</td><td className="num text-right">{whole(r.oi)}</td><td className="num text-right">{r.change == null ? "—" : signedWhole(r.change)}</td></tr>
          ))}
          {!rows.length && <tr><td colSpan={4} className="text-mute">No open interest yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** One sentence on the biggest change, in words a trader would use. */
export function headline(c: Change): string {
  const what = `${at(c.strike)} ${c.right === "call" ? "calls" : "puts"}`;
  const moved = `${what}: ${whole(Math.abs(c.change))} ${c.change > 0 ? "added" : "closed"} since the last close`;
  if (!c.action) return `The biggest change is in the ${moved}. Volatility there cannot be compared with the last close, so who pushed is unknown.`;
  if (c.action === "unclear") return `The biggest change is in the ${moved}. Volatility barely moved there, so it does not show who pushed.`;
  const reads = { written: "fell, which reads as new selling", bought: "rose, which reads as new buying", writers_out: "rose, which reads as sellers getting out", buyers_out: "fell, which reads as buyers getting out" }[c.action];
  return `The biggest change is in the ${moved}. Volatility at that strike ${reads}.`;
}

export function Positioning({ slice, since }: { slice: AnalyzedSlice; since?: string }) {
  const [all, setAll] = useState(false);
  const calls = levels(slice, "call"), puts = levels(slice, "put");
  const list = changes(slice, all ? 20 : 8), sums = totals(slice);
  const shares = gammaShare(slice);
  const centre = slice.rows.findIndex((r) => r.strike === atTheMoney(slice)?.strike);
  const shown = slice.rows.slice(Math.max(0, centre - AROUND), centre + AROUND + 1);
  const share = new Map(shares.map((s) => [s.strike, s.share]));
  // The desk streams only the strikes around the price, so every figure here is about those and no others.
  const read = slice.rows.length ? `the ${slice.rows.length} strikes being read, ${at(slice.rows[0].strike)} to ${at(slice.rows.at(-1)!.strike)}` : "no strikes yet";
  return (
    <section className="space-y-6" aria-label="Positioning">
      <div className="space-y-2">
        <h3 className="max-w-[60ch] text-[20px] font-semibold leading-snug">
          {calls[0] && puts[0] ? `Most open calls sit at ${at(calls[0].strike)} and most open puts at ${at(puts[0].strike)}, with the price at ${at(Math.round(slice.forward))}.` : "Waiting for open interest."}
        </h3>
        <p className="max-w-[75ch] text-[15.5px] text-dim">Everything below counts {read}. Positions outside them are not seen.</p>
        {list[0] && <p className="max-w-[75ch] text-[15.5px]">{headline(list[0])}</p>}
        {sums && <p className="text-[15.5px] text-dim">Since {since ? `the close of ${since}` : "the last close"}, across those strikes open calls changed by <b className="num">{signedWhole(sums.call)}</b> and open puts by <b className="num">{signedWhole(sums.put)}</b>, in the units ICICI reports.</p>}
        {!sums && <p className="hint">This feed does not send the change in open interest, so only where the positions sit is shown.</p>}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <LevelTable title="Calls above the price" rows={calls} />
        <LevelTable title="Puts below the price" rows={puts} />
      </div>
      <Note>Of the strikes read, these hold the most contracts on this expiry. Traders often call them resistance and support. Tested on Nifty from July 2025 to March 2026, using the previous day's open interest: price did not turn at the biggest of them more often than at ordinary strikes.</Note>

      <Bars title="Open interest by strike (calls left and red, puts right and green)" rows={shown.map((r) => ({ strike: r.strike, values: [
        { v: r.call?.oi ?? 0, label: `calls ${whole(r.call?.oi ?? 0)}`, className: "fill-ask" },
        { v: r.put?.oi ?? 0, label: `puts ${whole(r.put?.oi ?? 0)}`, className: "fill-bid" },
      ] }))} />
      {sums && <>
        <Bars title="Change since the last close" rows={shown.map((r) => ({ strike: r.strike, values: [
          { v: r.call?.oi_change ?? 0, label: `calls ${signedWhole(r.call?.oi_change ?? 0)}`, className: "fill-ask" },
          { v: r.put?.oi_change ?? 0, label: `puts ${signedWhole(r.put?.oi_change ?? 0)}`, className: "fill-bid" },
        ] }))} />
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{["Biggest changes", "Open interest", "Volatility there", "Reads as"].map((h, i) => <th key={h} className={i === 1 || i === 2 ? "text-right" : ""}>{h}</th>)}</tr></thead>
            <tbody>
              {list.map((c) => (
                <tr key={`${c.strike}${c.right}`}>
                  <td className="num">{at(c.strike)} {c.right}</td>
                  <td className="num text-right">{signedWhole(c.change)}</td>
                  <td className="num text-right">{c.vol == null ? "—" : `${c.vol > 0 ? "+" : ""}${(c.vol * 100).toFixed(2)} pts`}</td>
                  <td className="wrap min-w-[150px]">{c.action ? ACTION[c.action] : "—"}</td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={4} className="text-mute">No change in open interest yet.</td></tr>}
            </tbody>
          </table>
        </div>
        {!all && list.length === 8 && <button type="button" className="btn btn-sm" onClick={() => setAll(true)}>Show 20</button>}
        <p className="hint max-w-[90ch]">Every contract has a buyer and a seller. “Selling” and “buying” say which side pushed, judged by whether volatility at that strike fell or rose since the last close; a move under a quarter of a point is not read. Volatility is used and not the premium, because a premium also moves with the index. Calls and puts at one strike share one volatility, so this cannot separate them there.</p>
      </>}

      <Bars title="Where hedging is concentrated (share of gamma times open contracts)" rows={shown.map((r) => ({ strike: r.strike, values: [
        { v: share.get(r.strike) ?? 0, label: `${((share.get(r.strike) ?? 0) * 100).toFixed(1)}% of the total`, className: "fill-accent" },
      ] }))} />
      <p className="hint max-w-[90ch]">
        {shares.length ? `${Math.round(nearShare(slice, shares) * 100)}% of the total across the strikes read sits within 1% of the price. ` : ""}
        A hedger of these contracts has to trade most when the price moves near the tallest bars. Which way they trade depends on who sold them, which open interest does not show.
        A 2025 study of Indian retail traders found they mostly hold bought options; where their sellers hedge, that would make them buy rises and sell falls, adding to a move. That is a reading, not a test.
      </p>
    </section>
  );
}
