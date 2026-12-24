"use client";

import type { VixPart, VixRealised as View } from "@/lib/engine";
import { LinePlot } from "../Plots";
import { ErrorNote } from "../ui";
import { More } from "./More";
import { useSeries } from "./useSeries";

const day = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const one = (v: number | null) => (v == null ? "—" : v.toFixed(1));
const of = (k: number, n: number) => (n ? `${Math.round((k / n) * 100)}% (${k} of ${n})` : "—");

/** The plain reading of the average gap, which is only called real when its whole range is on one side of zero. */
export function gapNote(d: Pick<View, "gap" | "gap_low" | "gap_high" | "separate">): string {
  const size = `${Math.abs(d.gap).toFixed(1)} points ${d.gap >= 0 ? "above" : "below"} what Nifty then did`;
  if (d.gap_low == null || d.gap_high == null) return `On average VIX was ${size}. With ${d.separate} separate 21 session periods, that is too few to say it is more than luck.`;
  const range = `95% range ${d.gap_low.toFixed(1)} to ${d.gap_high.toFixed(1)}`;
  return d.gap_low > 0 || d.gap_high < 0
    ? `On average VIX was ${size} (${range}), across ${d.separate} separate 21 session periods. A gap this size is unlikely to be luck.`
    : `On average VIX was ${size}, but the ${range} includes zero, so this could be luck.`;
}

function Row({ p }: { p: VixPart }) {
  return (
    <tr>
      <td className="wrap">{p.name}<span className="num block text-[13px] text-mute">{p.days ? `VIX ${one(p.from_vix)} to ${one(p.to_vix)}` : "No days"}</span></td>
      <td className="num text-right">{one(p.vix)}</td>
      <td className="num text-right font-semibold">{one(p.realised)}</td>
      <td className="num text-right">{of(p.higher, p.days)}</td>
      <td className="num text-right">{of(p.inside, p.days)}</td>
    </tr>
  );
}

export function VixRealised() {
  return <More label="India VIX against what Nifty then did"><Vix /></More>;
}

function Vix() {
  const { data, error } = useSeries<View & { locked_from: string | null }>("/api/markets/vix?market=nse&symbol=NIFTY&horizon=21");
  const title = <h2 className="text-[22px] font-semibold leading-snug">India VIX against what Nifty then did</h2>;
  if (error) return <section className="space-y-3">{title}<ErrorNote>{error}</ErrorNote></section>;
  if (!data) return <section className="space-y-3">{title}<p className="hint" role="status">Reading every stored day. This can take a minute the first time.</p></section>;
  const { all, worst: w, series: s } = data;
  return (
    <section className="space-y-4" aria-label="India VIX against what Nifty then did">
      {title}
      <p className="max-w-[75ch] text-[16px]">
        From {day(data.from)} to {day(data.to)}, India VIX averaged <b className="num">{one(all.vix)}</b> and Nifty then moved at <b className="num">{one(all.realised)}</b> a year over the next {data.horizon} sessions. {gapNote(data)}
      </p>
      {data.locked_from && <p className="text-[15px] font-medium text-caution">You hold back prices from {day(data.locked_from)} for an out of sample test, so nothing from that date on is read here.</p>}
      <LinePlot title="Expected and actual yearly volatility, %" labels={s.dates} values={s.vix} other={{ name: "VIX that day", other: "Nifty over the next 21 sessions", values: s.realised }}
        hint="Where the first line is higher, the market feared more movement than came. Where the second is higher, Nifty moved more than option prices allowed for." />
      <div className="table-wrap">
        <table className="table">
          <thead><tr>{["VIX level that day", "Average VIX", "What Nifty then did", "VIX was higher", "Ended inside VIX's range"].map((h, i) => <th key={h} className={i ? "text-right" : ""}>{h}</th>)}</tr></thead>
          <tbody>{data.levels.map((p) => <Row key={p.name} p={p} />)}<Row p={all} /></tbody>
        </table>
      </div>
      <p className="text-[15.5px]">The worst day to have trusted it was {day(w.date)}: VIX said <b className="num">{one(w.vix)}</b> and Nifty then moved at <b className="num">{one(w.realised)}</b>.</p>
      <p className="hint max-w-[90ch]">
        What Nifty did is the root of the mean squared daily close to close move over the next {data.horizon} sessions, at 252 sessions a year. The range is VIX divided by 100, times the square root of {data.horizon}/252, either side of that day&apos;s close; a fair estimate would hold it about 68% of the time.
        Neighbouring days share most of their {data.horizon} sessions, so {all.days} days are only {data.separate} separate periods.
        {data.skipped > 0 && ` ${data.skipped} days are left out because stored sessions are missing after them.`}
        {" "}This compares two volatilities. It is not the profit from selling options, which also pays costs and can lose far more than it earns in a sharp move.
      </p>
    </section>
  );
}
