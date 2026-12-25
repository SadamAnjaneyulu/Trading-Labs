"use client";

import { useState } from "react";
import type { Block, Blocks15 as Reading, Chance } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { price } from "./PriceChart";
import { useReading } from "./useReading";

const CHANCES: Chance[] = ["70", "80", "90"];

/** From docs/BLOCKS15.md: change these only with a new run recorded there. */
const NEWER: Record<string, string> = {
  NIFTY: "On 355 newer Nifty days (10 July 2025 to 22 December 2026) the whole-block ranges held 68%, 79% and 90% of the time. The 9:15 block was weaker there: its 80% range held 73% of the time.",
  BANKNIFTY: "Bank Nifty has not been checked on days after 14 November 2024. Those days are still held back.",
  SENSEX: "Sensex has not been checked on days after 14 November 2024, and it has only 254 earlier days.",
};

const inside = (b: Block, kind: "ends" | "stays", chance: Chance) => {
  const r = b.ranges[kind][chance];
  if (!b.seen) return null;
  return kind === "ends" ? b.seen.close >= r.low && b.seen.close <= r.high : b.seen.low >= r.low && b.seen.high <= r.high;
};

function Answer({ data: d, name }: { data: Reading; name: string }) {
  const [chance, pick] = useState<Chance>("80");
  const now = d.blocks[d.blocks.length - 1];
  const finished = d.blocks.filter((b) => b.done && b.seen);
  const kept = finished.filter((b) => inside(b, "stays", chance)).length;
  const sample = d.record.stays["80"].blocks;
  return (
    <div className="space-y-4">
      <p className="text-[15px] text-dim">{name} on {d.date}, read up to {d.as_at} IST.</p>
      {d.stale && <p className="text-[15px] font-medium text-caution">The stored data ends on {d.data_to}. If the market traded after that, download it first, or these ranges are wrong.</p>}
      <p className="text-[20px] font-semibold leading-snug">
        {now.from} to {now.to}: fixed at {now.from} from {price(now.price)}.{now.done ? " This block is over." : ""}
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr>
            <th>Chance</th>
            <th className="text-right">Whole 15 minutes, from</th><th className="text-right">to</th><th className="text-right">Held before</th>
            <th className="text-right">At {now.to}, from</th><th className="text-right">to</th><th className="text-right">Held before</th>
          </tr></thead>
          <tbody>
            {CHANCES.map((c) => (
              <tr key={c}>
                <td>{c}%</td>
                <td className="num text-right font-semibold">{price(now.ranges.stays[c].low)}</td>
                <td className="num text-right font-semibold">{price(now.ranges.stays[c].high)}</td>
                <td className="num text-right">{pct01(d.record.stays[c].stayed_inside, 0)}</td>
                <td className="num text-right font-semibold">{price(now.ranges.ends[c].low)}</td>
                <td className="num text-right font-semibold">{price(now.ranges.ends[c].high)}</td>
                <td className="num text-right">{pct01(d.record.ends[c].ended_inside, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[15.5px]">&ldquo;Whole 15 minutes&rdquo; means price never left the range. &ldquo;At {now.to}&rdquo; means it was inside when the block ended, wherever it went in between.</p>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Chance shown for today's blocks">
        <h3 className="mr-2 text-[18px] font-semibold">Today&apos;s blocks</h3>
        {CHANCES.map((c) => <button key={c} type="button" aria-pressed={chance === c} className={chance === c ? "btn-primary" : "btn"} onClick={() => pick(c)}>{c}%</button>)}
      </div>
      <p className="text-[15.5px]">Price stayed inside the {chance}% range for the whole block in <b className="num">{kept} of {finished.length}</b> finished blocks today. One day is too few to judge the chance.</p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Block</th><th className="text-right">Range from</th><th className="text-right">to</th><th className="text-right">Low seen</th><th className="text-right">High seen</th><th>Stayed inside</th></tr></thead>
          <tbody>
            {[...d.blocks].reverse().map((b) => {
              const held = inside(b, "stays", chance);
              return (
                <tr key={b.from}>
                  <td className="num">{b.from} to {b.to}</td>
                  <td className="num text-right">{price(b.ranges.stays[chance].low)}</td>
                  <td className="num text-right">{price(b.ranges.stays[chance].high)}</td>
                  <td className="num text-right">{b.seen ? price(b.seen.low) : ""}</td>
                  <td className="num text-right">{b.seen ? price(b.seen.high) : ""}</td>
                  <td>{held === false ? "No" : !b.done ? "Running" : held ? "Yes" : "No data"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[15.5px]">{NEWER[d.symbol]}</p>
      <Note>
        These ranges say how far price is likely to move, not which way. An 80% range is meant to fail about 2 times in 10.
        &ldquo;Held before&rdquo; is the share of {sample.toLocaleString("en-IN")} past blocks, {d.counted_from} to {d.fitted_to}.
        The model is fixed: fitted on this index&apos;s days up to {d.fitted_to} and not changed since. Each new day only feeds it.
        The 9:15 block has no bars of its own yet, so it is worked out from the gap, yesterday and India VIX.
        Expiry days have not been checked on their own.
        {d.locked_from && ` Prices from ${d.locked_from} are held back: they are read here only as inputs, never to fit or count.`}
      </Note>
    </div>
  );
}

/** Fixed ranges for each 15 minute block of today. It asks ICICI, so it starts only when asked to. */
export function Blocks15({ symbol, name, shared }: { symbol: string; name: string; shared?: { data?: Reading; error?: string } }) {
  const [asked, setOn] = useState(false);
  const own = useReading<Reading>(`/api/markets/blocks15?symbol=${symbol}`, asked && !shared);
  const on = asked || !!shared;
  const { data, error } = shared ?? own;
  return (
    <section className="panel space-y-4" aria-label="15 minute ranges">
      <h2 className="panel-title">15 minute ranges</h2>
      {!on && (
        <div className="space-y-2">
          <button type="button" className="btn-primary" onClick={() => setOn(true)}>Show today&apos;s ranges</button>
          <p className="hint">How far price is likely to move in each 15 minute block, at 70, 80 and 90%. Each range is fixed when its block starts.</p>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data ? <Answer data={data} name={name} /> : on && !error && <p className="hint" role="status">Reading today&apos;s bars. This can take a minute.</p>}
    </section>
  );
}
