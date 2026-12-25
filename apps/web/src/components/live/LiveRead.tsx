"use client";

import { useMemo, useState } from "react";
import { pct01 } from "@/lib/format";
import { pastPaths, spread, usualAhead, type GarchFit } from "@/lib/live/paths";
import { endAbove, movedToday, touchChance } from "@/lib/live/read";
import { LinePlot } from "../Plots";
import { Kpi, Note } from "../ui";
import { Choice } from "./GarchPanel";

const price = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: v >= 1000 ? 0 : 2 });
const chance = (v: number) => (v > 0 && v < 0.01 ? "under 1%" : v < 1 && v > 0.99 ? "over 99%" : `${Math.round(100 * v)}%`);
const date = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** How much of a usual day the price has already moved. `priced` and `history` are one day log standard deviations. */
export function MoveGauge({ symbol, now, close, closeDay, priced, history }: {
  symbol: string; now: number; close: number; closeDay: string; priced: number; history: number | null;
}) {
  const { move, used } = movedToday(now, close, priced);
  const share = Math.round(100 * used);
  return (
    <section className="panel space-y-3" aria-label="Today so far">
      <h3 className="text-heading font-semibold leading-snug">
        {symbol} is {move >= 0 ? "up" : "down"} {pct01(Math.abs(Math.expm1(move)), 2)} since the close of {date(closeDay)}: {share}% of a usual day is used.
      </h3>
      <div className="relative h-4 rounded-[4px] bg-desk" role="meter" aria-label="Share of a usual day's move used" aria-valuemin={0} aria-valuemax={200} aria-valuenow={Math.min(share, 200)}>
        <div className={`h-full rounded-[4px] ${used > 1 ? "bg-caution" : "bg-accent"}`} style={{ width: `${Math.min(used / 2, 1) * 100}%` }} />
        <div className="absolute inset-y-[-3px] left-1/2 w-0.5 bg-text" />
      </div>
      <div className="num flex justify-between text-xs text-mute"><span>0%</span><span>100%, a usual day</span><span>200%</span></div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Kpi label="Price now, from option prices" value={price(now)} note={`close was ${price(close)}`} />
        <Kpi label="Usual day, option prices" value={`±${pct01(priced, 2)}`} note={`±${price(close * priced)} points`} />
        <Kpi label="Usual day, past prices (GARCH)" value={history == null ? "—" : `±${pct01(history, 2)}`} note={history == null ? "Waiting for daily closes" : `±${price(close * history)} points`} />
      </div>
      <Note>Above 100% means a bigger day than usual. It does not say the price will turn back or keep going. Neither has been tested here.</Note>
    </section>
  );
}

type Span = "day" | "expiry";

/** Odds of reaching a price from where it is now. A formula, so it moves with the price with nothing to simulate. */
export function LiveOdds({ now, forward, daySigma, expirySigma, expiry, step }: {
  now: number; forward: number; daySigma: number; expirySigma: number; expiry: string; step: number;
}) {
  const [span, setSpan] = useState<Span>("day");
  const [asked, setAsked] = useState("");
  // Touching is judged from today's price. Finishing is judged around where the options expect it to end.
  const sigma = span === "day" ? daySigma : expirySigma, from = now, end = span === "day" ? now : forward;
  const touch = (v: number) => touchChance(from, v, sigma, end);
  const beyond = (v: number) => (v >= from ? endAbove(end, v, sigma) : 1 - endAbove(end, v, sigma));
  const round = (v: number) => (step > 0 ? Math.round(v / step) * step : v);
  const usual = [...new Set([-2, -1, -0.5, 0.5, 1, 2].map((k) => round(from * Math.exp(k * sigma))))].filter((v) => v > 0);
  const own = Number(asked) > 0 ? Number(asked) : null;
  const level = own ?? round(from * Math.exp(sigma));
  const above = level >= from;
  const when = span === "day" ? "within one day" : `before ${date(expiry.slice(0, 10))}`;
  return (
    <section className="panel space-y-3" aria-label="Odds from the price now">
      <h3 className="text-heading font-semibold leading-snug">
        From {price(from)}, about {chance(touch(level))} chance of touching {price(level)} {when}, and {chance(beyond(level))} of finishing {above ? "above" : "below"} it.
      </h3>
      <div className="flex flex-wrap items-end gap-4">
        <Choice label="Time span" options={[["day", "One day"], ["expiry", "By expiry"]] as const} value={span} onChange={setSpan} />
        <label className="field">Your price
          <input className="input num !w-36" type="number" min="0" step="any" placeholder={String(level)} value={asked} onChange={(e) => setAsked(e.target.value)} />
        </label>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th className="text-right">Price</th><th className="text-right">Chance of touching it</th><th className="text-right">Chance of finishing beyond it</th></tr></thead>
          <tbody>
            {usual.map((v) => (
              <tr key={v}>
                <td className="num text-right font-semibold">{price(v)}</td>
                <td className="num text-right">{chance(touch(v))}</td>
                <td className="num text-right">{chance(beyond(v))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Note>These are the odds that option prices imply, from a bell curve. They have not been checked against what happened, real markets make big moves more often, and they say nothing about direction.</Note>
    </section>
  );
}

const AHEAD = 10;

/** GARCH run from today's price: what tomorrow's usual move becomes if today ends here. */
export function TomorrowSize({ fit, now, close }: { fit: GarchFit; now: number; close: number }) {
  const move = Math.log(now / close), usual = usualAhead(fit, move, AHEAD), today = Math.sqrt(fit.next_var);
  return (
    <section className="panel space-y-3" aria-label="Tomorrow's usual move">
      <h3 className="text-heading font-semibold leading-snug">
        If today ends here, a usual day tomorrow is ±{pct01(usual[0], 2)} (±{price(now * usual[0])} points). Today's was ±{pct01(today, 2)}.
      </h3>
      <LinePlot title="Usual move of each coming session, %" labels={usual.map((_, k) => `Day ${k + 1}`)} values={usual.map((v) => 100 * v)}
        hint="It redraws as the price moves. A big move today lifts the line, which then settles back over the following days." />
      <Note>GARCH from past daily closes, plus today's move so far. It says how big, not which way, and it cannot see an event coming. In our earlier test a simpler model (HAR) sized days better than GARCH.</Note>
    </section>
  );
}

const PATHS = 2000, DRAWN = 60, W = 1000, H = 260;

/** Simulated paths that start at the price now and are drawn from real past days. */
export function LivePaths({ closes, now }: { closes: number[]; now: number }) {
  const [days, setDays] = useState(5);
  // Drawn once for these closes; a new price only moves them.
  const paths = useMemo(() => pastPaths(closes, days, PATHS, 7), [closes, days]);
  const bands = useMemo(() => (paths.length ? Array.from({ length: days }, (_, d) => spread(paths, d, [0.05, 0.25, 0.5, 0.75, 0.95])) : []), [paths, days]);
  if (!paths.length) return <p className="panel hint">The simulation needs at least 60 past days.</p>;
  const at = (m: number) => now * Math.exp(m);
  const sample = paths.slice(0, DRAWN);
  const low = Math.min(...sample.flat(), ...bands.map((b) => b[0])), high = Math.max(...sample.flat(), ...bands.map((b) => b[4]));
  const x = (d: number) => (W * d) / days, y = (m: number) => H - 8 - ((H - 16) * (m - low)) / (high - low || 1);
  const line = (p: number[]) => [0, ...p].map((m, d) => `${d ? "L" : "M"}${x(d).toFixed(1)},${y(m).toFixed(1)}`).join("");
  const area = (lo: number, hi: number) => `${line(bands.map((b) => b[hi]))}${[...bands].reverse().map((b, i) => `L${x(days - i).toFixed(1)},${y(b[lo]).toFixed(1)}`).join("")}Z`;
  const end = bands[days - 1];
  return (
    <section className="panel space-y-3" aria-label="Simulation from the price now">
      <h3 className="text-heading font-semibold leading-snug">
        From {price(now)}, 9 in 10 paths end between {price(at(end[0]))} and {price(at(end[4]))} after {days === 1 ? "1 session" : `${days} sessions`}.
      </h3>
      <Choice label="Sessions ahead" options={[[1, "1 day"], [5, "5 days"], [10, "10 days"], [20, "20 days"]] as const} value={days} onChange={setDays} />
      <div className="flex gap-2">
        <div className="num flex flex-col justify-between text-xs text-mute"><span>{price(at(high))}</span><span>{price(at(low))}</span></div>
        <svg className="h-64 min-w-0 grow" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Simulated paths from the price now">
          <path d={area(0, 4)} className="fill-accent" opacity="0.12" />
          <path d={area(1, 3)} className="fill-accent" opacity="0.18" />
          {sample.map((p, i) => <path key={i} d={line(p)} fill="none" className="stroke-mute" strokeOpacity="0.35" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
          <path d={line(bands.map((b) => b[2]))} fill="none" className="stroke-text" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          <line x2={W} y1={y(0)} y2={y(0)} className="stroke-mute" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="num flex justify-between text-xs text-mute"><span>Now</span><span>{days === 1 ? "Next session" : `${days} sessions ahead`}</span></div>
      <p className="hint">Dark band: half of the paths. Light band: 9 in 10. {PATHS.toLocaleString("en-IN")} paths, {DRAWN} drawn.</p>
      <Note>Each path strings together real days from the {closes.length} past closes, five in a row, with the past drift taken out. Sessions are counted in full from now. It shows how far, not which way, and it has not been scored on recent days.</Note>
    </section>
  );
}
