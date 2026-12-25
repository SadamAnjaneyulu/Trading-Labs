"use client";

import { useState } from "react";
import type { Count, LevelRow, Outlook, Reach, RangeSpan } from "@/lib/engine";
import { group, tfName, type ChartVenue } from "@/lib/live/candles";
import { pct01 } from "@/lib/format";
import { lotsFor } from "@/lib/live/size";
import { ErrorNote, Note } from "../ui";
import { ChartControls, price, PriceChart, useChartChoice } from "./PriceChart";
import { useSeries } from "./useSeries";

/** Label and the number of sessions it stands for. */
const LOOKBACKS = [["1 day", 1], ["3 days", 3], ["1 week", 5], ["1 month", 21], ["3 months", 63]] as const;
const VERDICT = { better: "Held more often than a random line", chance: "No better than a random line", few: "Too few touches to say" };
const oneIn: Record<string, string> = { "0.5": "1 in 2", "0.25": "1 in 4", "0.1": "1 in 10" };

const share = (p: number | null) => (p == null ? "—" : pct01(p, 0));
const signed = (x: number, digits = 2) => `${x > 0 ? "+" : ""}${pct01(x, digits)}`;
const count = (c: Count) => (c.n ? <><b className="font-semibold">{share(c.p)}</b> <span className="text-mute">{c.k} of {c.n}</span></> : <span className="text-mute">No such day</span>);
const daysOld = (last: string) => Math.floor((Date.now() - Date.parse(last + "T00:00:00Z")) / 86_400_000);

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr>{head.map((h, i) => <th key={h} className={i ? "text-right" : ""}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Part({ title, how, children }: { title: string; how: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-[18px] font-semibold">{title}</h3>
      {children}
      <p className="hint max-w-[90ch]">{how}</p>
    </section>
  );
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** The lot size is typed by the user: exchanges change it, so none is filled in. */
function LotSize({ move }: { move: number }) {
  const [risk, setRisk] = useState("");
  const [lot, setLot] = useState("");
  const out = lotsFor(Number(risk), move, Number(lot));
  return (
    <Part title="How many lots that move allows" how="Lots = rupees you can risk ÷ (expected move × lot size), rounded down. It is for futures: an option's price does not move point for point. The expected move is a typical size, not the most: price often goes further, so it is not a stop. Sizing this way keeps the risk steady. It does not create profit.">
      <div className="flex flex-wrap gap-3">
        <label className="field">
          <span>Rupees you can risk</span>
          <input className="input num" inputMode="numeric" value={risk} onChange={(e) => setRisk(e.target.value)} />
        </label>
        <label className="field">
          <span>Lot size of the contract</span>
          <input className="input num" inputMode="numeric" value={lot} onChange={(e) => setLot(e.target.value)} />
        </label>
      </div>
      <p className="text-[16px]" role="status">
        {!out ? "Type both to see the number of lots."
          : out.lots ? <><b className="num">{out.lots}</b> {out.lots === 1 ? "lot" : "lots"}. A move of {price(move)} points against you loses {rupees(out.perLot)} a lot, {rupees(out.lots * out.perLot)} in all.</>
          : <>None. One lot already loses {rupees(out.perLot)} on a move of {price(move)} points, more than you allowed.</>}
      </p>
    </Part>
  );
}

function Range({ span }: { span: RangeSpan }) {
  return (
    <Table head={["How often", "Low to high from the last close", "Stayed inside on past blocks", "High minus low"]}>
      {span.rows.map((r) => (
        <tr key={r.q}>
          <td>{r.label}</td>
          <td className="num text-right font-semibold">{price(r.low)} to {price(r.high)}</td>
          <td className="num text-right">{r.checked?.of ? `${r.checked.inside} of ${r.checked.of}` : "Not enough"}</td>
          <td className="num text-right">{pct01(r.width, 2)}</td>
        </tr>
      ))}
    </Table>
  );
}

const verdictOf = (r: Reach) => (r.held == null ? "Too few days to check" : r.held ? "Matched its odds" : "Did not match its odds");

function Levels({ rows }: { rows: LevelRow[] }) {
  return (
    <Table head={["Level", "Price", "From last close", "Held when touched", "Random line", "What the test says"]}>
      {rows.map((r) => (
        <tr key={r.key}>
          <td>{r.name}</td>
          <td className="num text-right font-semibold">{price(r.price)}</td>
          <td className="num text-right">{signed(r.away)}</td>
          <td className="num text-right">{share(r.rate)}<span className="block text-[13px] text-mute">{r.held} of {r.resolved}</span></td>
          <td className="num text-right">{share(r.random)}</td>
          <td className={`wrap ${r.verdict === "better" ? "font-semibold" : "text-mute"}`}>{VERDICT[r.verdict]}</td>
        </tr>
      ))}
    </Table>
  );
}

/** The quantitative read of the next session, counted from stored sessions. */
export function NextSession({ market, symbol, name, india }: { market: string; symbol: string; name: string; india: boolean }) {
  const [days, setDays] = useState<number>(5);
  const crypto = market.startsWith("binance");
  const venue: ChartVenue = india ? "india" : crypto ? "crypto" : "us";
  const allowed = crypto ? [15, 30, 60, 240, 1440] : [5, 15, 30, 60, 240, 1440];
  const choice = useChartChoice("tl-chart-next", 15, allowed);
  const { data, error } = useSeries<Outlook & { locked_from: string | null }>("/api/markets/outlook?" + new URLSearchParams({ market, symbol, days: String(days) }));
  const picker = (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[14.5px] text-dim">Look back</span>
      <div role="group" aria-label="Look back" className="flex w-fit flex-wrap rounded-[var(--r-ctl)] border border-line-strong p-0.5">
        {LOOKBACKS.map(([label, n]) => <button key={n} type="button" aria-pressed={n === days} onClick={() => setDays(n)}
          className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${n === days ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{label}</button>)}
      </div>
    </div>
  );
  if (error) return <div className="space-y-3">{picker}<ErrorNote>{error}</ErrorNote></div>;
  if (!data) return <div className="space-y-3">{picker}<p className="hint" role="status">Fitting the forecast and testing it on past sessions. This can take a minute the first time.</p></div>;

  const { forecast: f, reach, implied, window: w, momentum, gaps, levels, ranges, probabilities: p } = data;
  const tf = Math.max(choice.tf, data.bar_minutes);
  const bars = group(data.bars, tf, venue);
  const stale = daysOld(data.last) > 4;
  const outer = reach.rows.filter((r) => r.chance === 0.1);
  const top = outer.find((r) => r.side === "above"), bottom = outer.find((r) => r.side === "below");
  const size = f.move / f.usual;
  return (
    <section className="space-y-8" aria-label={`Next session of ${name}`}>
      <div className="space-y-2">
        <h2 className="max-w-[40ch] text-[24px] font-semibold leading-snug sm:text-[28px]">
          Expect a move of about {pct01(f.move, 2)}, or {price(data.close * f.move)} points, in the next session.
        </h2>
        <p className="max-w-[75ch] text-[15.5px] text-dim">
          {name} last closed at {price(data.close)} on {data.last}. That is {size < 0.85 ? "calmer than usual" : size > 1.15 ? "wilder than usual" : "about usual"}:
          {" "}the forecast is above {pct01(f.rank, 0)} of the last {f.rank_of} days&apos; forecasts. It says how far price may travel, not which way.
          {top && bottom && ` 1 day in 10 reaches ${price(top.price)} above, and 1 in 10 reaches ${price(bottom.price)} below.`}
        </p>
        {stale && <p className="text-[15px] font-medium text-caution">The stored prices end on {data.last}, {daysOld(data.last)} days ago, so this is not about the next trading day.{data.locked_from ? "" : " Download newer data first."}</p>}
        {data.locked_from && <p className="text-[15px] font-medium text-caution">You hold back prices from {data.locked_from} for an out of sample test, so nothing from that date on is read below.</p>}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">{picker}<ChartControls choice={choice} allowed={allowed} /></div>
        <PriceChart drawKey={`${market}:${symbol}`} bars={bars} style={choice.style} tf={tf} venue={venue} fit={`${market}:${symbol}:${data.days}:${tf}`}
          label={`The last ${w.name} in ${tfName(tf)} bars with tomorrow's levels`}
          levels={[
            ...reach.rows.map((r) => ({ price: r.price, label: `${oneIn[String(r.chance)]} ${r.side}`, strong: true })),
            ...levels.map((l) => ({ price: l.price, label: l.name })),
          ]} />
        <Note>Solid lines are prices the next session reaches with the odds written on them. Dashed lines are where most trade happened over the last {w.name}, which is the stretch the chart shows.</Note>
        <dl className="num grid gap-x-10 text-[15px] sm:grid-cols-2 xl:grid-cols-3">
          {([
            [`Change over ${w.name}`, `${signed(w.change)}, above ${pct01(w.change_rank, 0)} of past ones`],
            ["High and low", `${price(w.high)} and ${price(w.low)}`],
            ["Size of swings", `${pct01(w.vol, 1)} a year, above ${pct01(w.vol_rank, 0)} of past ones`],
            ["Width, high to low", `${pct01(w.width, 2)}, above ${pct01(w.width_rank, 0)} of past ones`],
            ["Last close sits", `${pct01(w.close_at, 0)} of the way up from the low`],
            ["How straight the path was", w.straightness == null ? "Needs more than 1 day" : pct01(w.straightness, 0)],
          ] as const).map(([k, v]) => <div key={k} className="flex items-baseline justify-between gap-4 border-b border-line-soft py-2.5"><dt className="text-dim">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>)}
        </dl>
        <p className="hint">{w.from} to {w.to}, ranked against {w.runs} earlier stretches of the same length, which overlap. Straightness is the net move divided by the sum of the daily moves.</p>
      </div>

      {india && <LotSize move={data.close * f.move} />}

      <Part title="Levels from probability" how={<>Each past day&apos;s high and low are measured from the close before it, in units of that day&apos;s forecast move. The level for 1 in 10 is the point only a tenth of days went beyond, scaled by tomorrow&apos;s forecast. The check repeats this day by day using earlier days only, over {reach.rows[0]?.of ?? 0} days. &quot;Matched&quot; means the stated odds lie inside the 95% interval of what happened.</>}>
        <Table head={["Reached by the next session", "Price", "From last close", "What happened on past days", "Check"]}>
          {reach.rows.map((r) => (
            <tr key={`${r.side}${r.chance}`}>
              <td>{oneIn[String(r.chance)]} days, {r.side}</td>
              <td className="num text-right font-semibold">{price(r.price)}</td>
              <td className="num text-right">{signed(r.move)}</td>
              <td className="num text-right">{r.of ? <>{pct01(r.reached / r.of, 0)} <span className="text-mute">{r.reached} of {r.of}</span></> : "—"}</td>
              <td className={`wrap ${r.held === false ? "font-semibold text-caution" : "text-mute"}`}>{verdictOf(r)}</td>
            </tr>
          ))}
        </Table>
      </Part>

      <Part title="Where the expected move comes from" how={<>HAR (Corsi, 2009) predicts the day&apos;s variance from the last day, week and month, each day&apos;s variance being its squared {data.bar_minutes} minute moves plus the overnight gap. It is refitted daily on earlier days only. The error is the QLIKE score over the same {f.scored} days, where smaller is better.</>}>
        <Table head={["Forecast", "Error on past days", "Is the difference more than luck?"]}>
          <tr><td className="font-semibold">{f.model}, used here</td><td className="num text-right font-semibold">{f.error.toFixed(3)}</td><td className="text-right text-mute">—</td></tr>
          {f.against.map((a) => (
            <tr key={a.name}>
              <td>{a.name}</td><td className="num text-right">{a.error.toFixed(3)}</td>
              <td className="wrap text-right">{a.error < f.error ? "It did better" : a.beaten ? "Yes, this one is worse" : "Not shown"}</td>
            </tr>
          ))}
        </Table>
      </Part>

      {india && symbol === "NIFTY" && (
        <Part title="What option prices expect" how="India VIX is the market's price for Nifty volatility over 30 days. Dividing by the square root of 252 gives a one day move. Option sellers charge extra for risk, so the close stays inside it more often than the 68% a fair estimate would give.">
          {implied
            ? <p className="text-[16px]">India VIX closed at <b className="num">{implied.vix.toFixed(2)}</b>, a one day move of <b className="num">{pct01(implied.move, 2)}</b> against the forecast&apos;s <b className="num">{pct01(f.move, 2)}</b>. The close stayed inside the VIX move on <b className="num">{implied.inside} of {implied.of}</b> days.</p>
            : <p className="text-[15.5px] text-dim">India VIX is not in the stored data yet. It comes with the other indices in the download.</p>}
        </Part>
      )}

      {momentum.length > 0 && (
        <Part title="Does the early move carry into the last half hour?" how="Two published patterns (Gao and others, 2018; Baltussen and others, 2021): buy the last half hour if the signal is up, sell it if down. A point is a hundredth of 1%. No costs are taken off, and a gain of a few points can disappear into them.">
          <Table head={["Signal", "Last half hour went the same way", "Average per day before costs", "What the test says"]}>
            {momentum.map((m) => (
              <tr key={m.name}>
                <td className="wrap min-w-[170px]">{m.name}</td>
                <td className="num text-right">{share(m.p)} <span className="text-mute">{m.k} of {m.n}</span></td>
                <td className="num text-right">{m.gain_bps == null ? "—" : `${m.gain_bps.toFixed(1)} points`}</td>
                <td className={`wrap ${m.better ? "font-semibold" : "text-mute"}`}>{m.better ? "More often than a coin" : "Could easily be a coin"}</td>
              </tr>
            ))}
          </Table>
        </Part>
      )}

      {gaps.length > 0 && (
        <Part title="If it opens with a gap" how="Gap size is measured against that day's forecast move: small is under a quarter of it, large is three quarters or more. Carried means the close was beyond the open in the direction of the gap. Filled means price got back to the previous close.">
          <Table head={["Gap", "Days", "Carried on to the close", "Filled the same day"]}>
            {gaps.map((g) => (
              <tr key={g.name}>
                <td>{g.name}</td><td className="num text-right">{g.n}</td>
                <td className="num text-right">{g.n ? <>{pct01(g.carried / g.n, 0)} <span className="text-mute">{g.carried} of {g.n}</span></> : "—"}</td>
                <td className="num text-right">{g.n ? <>{pct01(g.filled / g.n, 0)} <span className="text-mute">{g.filled} of {g.n}</span></> : "—"}</td>
              </tr>
            ))}
          </Table>
        </Part>
      )}

      <Part title={`Where trade happened in the last ${w.name}`} how={<>A volume profile: the price with the most trade, and the band holding 70% of it. On every past day it is worked out from the days before, then compared with random lines at the same distance from the open. A level held when price moved back by a quarter of a usual day&apos;s range before moving that far through. {data.kinds_tested} levels are tested, so one counts only if luck would give its result less than 1 time in {Math.round(data.kinds_tested / 0.05)}.{!data.by_volume && " This instrument has no traded volume, so time spent at each price is used."}</>}>
        <Levels rows={levels} />
      </Part>

      <Part title="Range for the next 5 sessions" how={<>From {ranges.week.n} blocks of 5 sessions, {ranges.week.first} to {ranges.week.last}, scaled by how much price was swinging then. The widest was {pct01(ranges.week.largest.width, 2)}, starting {ranges.week.largest.from}.</>}>
        <Range span={ranges.week} />
      </Part>

      <Part title="What usually happens next" how="Counts of what happened, not a forecast of direction. After a close near the top of a day, price starts nearer that high, so crossing it more often is mostly distance. A figure from fewer than 30 days can easily be luck.">
        <Table head={["In the next session, price", "All past days", `After a close near the ${p.close_at}, like the last one`]}>
          {p.day.map((r) => <tr key={r.name}><td className="wrap">{r.name}</td><td className="num text-right">{count(r.all)}</td><td className="num text-right">{count(r.like)}</td></tr>)}
        </Table>
        <Table head={["In the next 5 sessions, price", "Past 5 session blocks"]}>
          {p.week.map((r) => <tr key={r.name}><td className="wrap">{r.name}</td><td className="num text-right">{count(r.all)}</td></tr>)}
        </Table>
      </Part>

      <p className="hint max-w-[90ch]">
        Tested on {data.sessions} sessions, {data.first} to {data.last}{data.left_out ? `, with ${data.left_out} short sessions left out` : ""}. This page runs many tests at once, so one of them can look good by chance.
        Not counted here: open interest and dealer positioning by strike, scheduled events such as central bank decisions and results days, and moves in other markets.
      </p>
    </section>
  );
}
