"use client";

import { useState } from "react";
import type { Morning } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { NewerDays } from "./NewerDays";
import { price } from "./PriceChart";
import { TouchOdds } from "./TouchOdds";
import { useSeries } from "./useSeries";

const HEADLINE = { calm: "A calm day is expected", normal: "A normal day is expected", wild: "A wild day is expected" };
const EXPIRY_MOVED = "2025-09-01";   // Nifty's weekly expiry went from Thursday to Tuesday

export const share = (k: number, n: number) => (n ? pct01(k / n, 0) : "—");

/** The forecast still carries the old Thursday expiry, so it is weakest on the two days that matter most to a seller. */
export function ExpiryWarning({ date }: { date: string }) {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (day !== 2 && day !== 4) return null;                  // the model marks Thursdays whatever days it learned on
  return (
    <p className="text-[15px] font-medium text-caution">
      {day === 2 ? "Tuesday is now Nifty's expiry day, and the forecast gives nothing extra for it." : "The forecast still treats Thursday as expiry day. Expiry is now Tuesday."} Expiry days have not been checked on their own.
    </p>
  );
}

/** The 1 and 2 SD levels around a price, with how often earlier days reached theirs. */
export function Levels({ levels, at, name }: { levels: Morning["levels"]; at: number; name: string }) {
  const row = (l: Morning["levels"][number]) => (
    <tr key={l.sd}>
      <td>{l.sd > 0 ? "+" : "−"}{Math.abs(l.sd)} SD</td>
      <td className="num text-right font-semibold">{price(l.price)}</td>
      <td className="num text-right">{share(l.reached, l.of)} <span className="text-mute">{l.reached} of {l.of}</span></td>
    </tr>
  );
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Level</th><th className="text-right">Price</th><th className="text-right">Reached on past days</th></tr></thead>
        <tbody>
          {levels.filter((l) => l.sd > 0).map(row)}
          <tr><td>{name}</td><td className="num text-right font-semibold">{price(at)}</td><td className="text-right text-mute">—</td></tr>
          {levels.filter((l) => l.sd < 0).map(row)}
        </tbody>
      </table>
    </div>
  );
}

function Answer({ data: d }: { data: Morning }) {
  return (
    <div className="space-y-3">
      <p className="text-[22px] font-semibold leading-snug">{HEADLINE[d.size.label]}. From open to close, one standard deviation is {price(d.sd_points)} points ({pct01(d.sd, 2)}).</p>
      {d.stale && <p className="text-[15px] font-medium text-caution">The stored data ends on {d.data_to}. If NSE traded after that, download it first, or the gap and yesterday&apos;s move are wrong.</p>}
      <ExpiryWarning date={d.date} />
      <p className="text-[15px] text-dim">For {d.date}. Open {price(d.open)}, a gap of {d.gap > 0 ? "+" : ""}{pct01(d.gap, 2)} from {price(d.last_close)} on {d.data_to}. India VIX closed at <span className="num">{d.vix.toFixed(2)}</span>.</p>
      <Levels levels={d.levels} at={d.open} name="Open" />
      <NewerDays passed>
        Every level was reached about as often as said, the size beat India VIX (narrowly), yesterday and last month, and calm, normal and wild days came out in that order. Since April 2026 the +1 SD level was reached on 25% of days, against 18% said.
      </NewerDays>
      <p className="text-[15.5px]">No option prices were compared. A calm or wild day may already be in the premium, so this alone does not say sell or buy.</p>
      <p className="text-[15.5px]">{d.closes.map((c, i) => <span key={c.sd}>{i ? ", and within " : "The close stayed within "}{c.sd} SD of the open on <b className="num">{share(c.inside, c.of)}</b></span>)} of past days.</p>
      <p className="text-[15.5px]">On {d.size.days} past {d.size.label} days, high to low was typically <b className="num">{pct01(d.size.range, 2)}</b> and Nifty closed more than 1% from the open on <b className="num">{share(d.size.over_1_percent, d.size.days)}</b>.</p>
      {d.touch ? <TouchOdds rows={d.touch} open={d.open} /> : d.touch_error && <p className="hint">No touch odds: {d.touch_error}</p>}
      <Note>
        This says how far Nifty may go, not which way. It gives no range or trend call: that was tested and did no better than luck.
        Past days are {d.counted_from} to {d.fitted_to}.
        {d.fitted_to < EXPIRY_MOVED && " The forecast learned when Nifty expired on Thursdays. Expiry is now Tuesday."}
        {d.locked_from && ` Prices from ${d.locked_from} are held back: they are read here only as today's inputs, never to fit or count.`}
      </Note>
    </div>
  );
}

function Result({ open }: { open: string }) {
  const { data, error } = useSeries<Morning>(`/api/markets/morning?${new URLSearchParams({ open })}`);
  return error ? <ErrorNote>{error}</ErrorNote>
    : data ? <Answer data={data} />
    : <p className="hint" role="status">Reading the stored sessions. This can take a minute.</p>;
}

/** What a desk can be told at 09:15: how far Nifty can go today. */
export function MorningCard({ open }: { /** Today's open when the page already has it. */ open?: number } = {}) {
  const [own, setTyped] = useState<string | null>(null);
  const [asked, ask] = useState({ open: "", time: 0 });     // each press reads again, even with the same open
  const typed = own ?? (open ? String(open) : "");
  const read = asked.open || (open ? String(open) : "");
  return (
    <section className="panel space-y-4" aria-label="The 9:15 card">
      <h2 className="panel-title">At 9:15</h2>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); ask((a) => ({ open: typed, time: a.time + 1 })); }}>
        <label className="field">Today&apos;s Nifty open
          <input className="input num !w-40" type="number" inputMode="decimal" min="1" max="1000000" step="0.05" required value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <button type="submit" className="btn-primary">Show today</button>
      </form>
      {read ? <Result key={`${asked.time}:${read}`} open={read} /> : <p className="hint">Enter the open to see how far Nifty can go today.</p>}
    </section>
  );
}
