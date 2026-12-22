"use client";

import { useState } from "react";
import type { Count, LevelRow, Outlook, RangeSpan } from "@/lib/engine";
import { joinSessions, tfName } from "@/lib/live/candles";
import { sessionDay } from "@/lib/live/session";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { ChartControls, price, PriceChart, useChartChoice } from "./PriceChart";
import { useSeries } from "./useSeries";

const DAYS = [3, 4, 7, 20];
const GROUP = { basic: "Basic", profile: "Where trade happened", reaction: "Where price turned" };
const VERDICT = { better: "Held more often than a random line", chance: "No better than a random line", few: "Too few touches to say" };

const share = (p: number | null) => (p == null ? "—" : pct01(p, 0));
const count = (c: Count) => (c.n ? <><b className="font-semibold">{share(c.p)}</b> <span className="text-mute">{c.k} of {c.n}</span></> : <span className="text-mute">No such day</span>);

function daysOld(last: string) {
  return Math.floor((Date.now() - Date.parse(last + "T00:00:00Z")) / 86_400_000);
}

function Levels({ rows, close }: { rows: LevelRow[]; close: number }) {
  return (
    <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Level</th><th className="text-right">Price</th><th className="text-right">From last close</th><th className="text-right">Held when touched</th><th className="text-right">Random line</th><th>What the test says</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.name}<span className="block text-[13px] text-mute">{GROUP[r.group]}{r.price >= close ? ", above" : ", below"}</span></td>
              <td className="num text-right font-semibold">{price(r.price)}</td>
              <td className="num text-right">{r.away > 0 ? "+" : ""}{pct01(r.away, 2)}</td>
              <td className="num text-right">{share(r.rate)}<span className="block text-[13px] text-mute">{r.held} of {r.resolved}</span></td>
              <td className="num text-right">{share(r.random)}</td>
              <td className={`wrap ${r.verdict === "better" ? "font-semibold" : "text-mute"}`}>{VERDICT[r.verdict]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Range({ title, span, windows }: { title: string; span: RangeSpan; windows: string }) {
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-[18px] font-semibold">{title}</h3>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>How often</th><th className="text-right">Low to high from the last close</th><th className="text-right">Stayed inside on past {windows}</th><th className="text-right">High minus low</th></tr></thead>
          <tbody>
            {span.rows.map((r) => (
              <tr key={r.q}>
                <td>{r.label}</td>
                <td className="num text-right font-semibold">{price(r.low)} to {price(r.high)}</td>
                <td className="num text-right">{r.checked?.of ? `${r.checked.inside} of ${r.checked.of}` : "Not enough"}</td>
                <td className="num text-right">{pct01(r.width, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">From {span.n} {windows}, {span.first} to {span.last}. The widest was {pct01(span.largest.width, 2)}, starting {span.largest.from}. A wider one can still happen.</p>
    </section>
  );
}

/** Everything about the next session that can be counted from stored sessions. */
export function NextSession({ market, symbol, name, india }: { market: string; symbol: string; name: string; india: boolean }) {
  const [days, setDays] = useState(4);
  const choice = useChartChoice("tl-chart-next", 15, market.startsWith("binance") ? [15, 30, 60] : undefined);
  const { data, error } = useSeries<Outlook & { locked_from: string | null }>("/api/markets/outlook?" + new URLSearchParams({ market, symbol, days: String(days) }));
  const picker = (
    <div role="group" aria-label="Past days looked at" className="flex w-fit rounded-[6px] border border-line-strong p-0.5">
      {DAYS.map((d) => <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}
        className={`h-8 cursor-pointer rounded-[4px] px-3 text-[14.5px] ${d === days ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{d} days</button>)}
    </div>
  );
  if (error) return <div className="space-y-3">{picker}<ErrorNote>{error}</ErrorNote></div>;
  if (!data) return <div className="space-y-3">{picker}<p className="hint" role="status">Reading past sessions and testing the levels. This can take a minute the first time.</p></div>;

  const { ranges, probabilities: p, levels } = data;
  const tf = Math.max(choice.tf, data.bar_minutes);
  const bars = joinSessions(data.bars, tf, (at) => sessionDay(at, india));
  const day = (at: number) => new Date(at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: india ? "Asia/Kolkata" : market.startsWith("binance") ? "UTC" : "America/New_York" });
  const usual = ranges.day.rows[1];
  const calm = ranges.vol_next / ranges.vol_usual;
  const stale = !data.locked_from && daysOld(data.last) > 4;
  const better = levels.filter((l) => l.verdict === "better");
  return (
    <section className="space-y-7" aria-label={`Next session of ${name}`}>
      <div className="space-y-2">
        <h2 className="max-w-[40ch] text-[24px] font-semibold leading-snug sm:text-[28px]">
          4 sessions in 5 should stay between {price(usual.low)} and {price(usual.high)}.
        </h2>
        <p className="max-w-[75ch] text-[15.5px] text-dim">
          {name} last closed at {price(data.close)} on {data.last}. Swings are expected to be {calm < 0.85 ? "smaller than usual" : calm > 1.15 ? "bigger than usual" : "about usual"}.
          {usual.checked && ` Checked on past days, price stayed inside both ends ${usual.checked.inside} times in ${usual.checked.of}.`}
          {better.length === 0 ? " None of the levels below has held more often than a random line." : ` Levels that held more often than a random line: ${better.map((l) => l.name.toLowerCase()).join(", ")}.`}
        </p>
        {stale && <p className="text-[15px] font-medium text-caution">The stored prices end on {data.last}, {daysOld(data.last)} days ago, so this is not about the next trading day. Download newer data first.</p>}
        {data.locked_from && <p className="text-[15px] font-medium text-caution">You hold back prices from {data.locked_from} for an out of sample test, so nothing from that date on is read here.</p>}
      </div>

      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">{picker}<ChartControls choice={choice} allowed={market.startsWith("binance") ? [15, 30, 60] : [5, 15, 30, 60]} /></div>
        <PriceChart tall bars={bars} slots={bars.length} style={choice.style} label={`The last ${data.days} sessions in ${tfName(tf)} bars with tomorrow's levels`}
          axis={(slot) => day(bars[Math.min(slot, bars.length - 1)].at).split(",")[0]} time={day}
          levels={levels.map((l) => ({ price: l.price, label: l.name, strong: l.group !== "basic" }))} />
        <Note>Solid lines are places where a lot of trade happened or price turned. Dashed lines are the everyday ones, such as the last high and low. The table below says which of them have really held.</Note>
      </div>

      <section className="space-y-2">
        <h3 className="text-[18px] font-semibold">Support and resistance, tested</h3>
        <Levels rows={levels} close={data.close} />
        <p className="hint max-w-[90ch]">
          Tested on {data.sessions} sessions, {data.first} to {data.last}{data.left_out ? `, with ${data.left_out} short sessions left out` : ""}. A level held when, after the first touch,
          price moved back by a quarter of a usual day&apos;s range before it moved that far through. The random line is the same distance from the open, taken from other days.
          {" "}{data.kinds_tested} kinds of level are tested, so a level counts only if luck would give its result less than 1 time in {Math.round(data.kinds_tested / 0.05)}.
          {!data.by_volume && " This instrument has no traded volume, so the most traded price and value area are worked out from time spent at each price."}
        </p>
      </section>

      <div className="grid gap-x-10 gap-y-6 2xl:grid-cols-2">
        <Range title="Range for the next session" span={ranges.day} windows="sessions" />
        <Range title="Range for the next 5 sessions" span={ranges.week} windows="5 session blocks" />
      </div>

      <section className="space-y-2">
        <h3 className="text-[18px] font-semibold">What usually happens next</h3>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>In the next session, price</th><th className="text-right">All past days</th><th className="text-right">After a close near the {p.close_at} of the day, like the last one</th></tr></thead>
            <tbody>{p.day.map((r) => <tr key={r.name}><td className="wrap">{r.name}</td><td className="num text-right">{count(r.all)}</td><td className="num text-right">{count(r.like)}</td></tr>)}</tbody>
          </table>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>In the next 5 sessions, price</th><th className="text-right">Past 5 session blocks</th></tr></thead>
            <tbody>{p.week.map((r) => <tr key={r.name}><td className="wrap">{r.name}</td><td className="num text-right">{count(r.all)}</td></tr>)}</tbody>
          </table>
        </div>
        <Note>These are counts of what happened, not a forecast of direction. After a close near the top of a day, price starts nearer that high, so crossing it more often is mostly distance and not an edge. A figure from fewer than 30 days can easily be luck.</Note>
      </section>
      <p className="hint max-w-[90ch]">Not counted here: news, results days, overnight moves in other markets, and option open interest.</p>
    </section>
  );
}
