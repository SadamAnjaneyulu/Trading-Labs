"use client";

import { useState } from "react";
import { pct01 } from "@/lib/format";
import { usualAhead, type GarchFit } from "@/lib/live/paths";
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
        <Kpi label="Usual day for risk, past prices (GARCH)" value={history == null ? "—" : `±${pct01(history, 2)}`} note={history == null ? "Waiting for daily closes" : `±${price(close * history)} points`} />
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
      <Note>For sizing risk, not direction. GARCH from past daily closes, plus today&apos;s move so far.</Note>
    </section>
  );
}

