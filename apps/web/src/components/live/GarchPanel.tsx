"use client";

import { useMemo, useState } from "react";
import { HeldBack } from "./HeldBackNote";
import { hasLive, More } from "./More";
import { afterMove, day, firstShown, garchHeadline, monthTicks, PERIODS, type GarchView } from "@/lib/live/garch";
import { Bars3D, type Bars } from "../Bars3D";
import { ErrorNote, LiveLine, Metrics, Note, Verdict } from "../ui";
import { Bands, DecayPlot, Key, LimitPlot } from "./GarchPlots";
import { price } from "./PriceChart";
import { useSeries } from "./useSeries";

const BOX = { lx: 1.15, ly: 0.52, tall: 0.62 }, START = { turn: 328, tilt: 27 };
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RECENT = 10;

export function Choice<T extends string | number>({ label, options, value, onChange }: { label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex w-fit flex-wrap rounded-[var(--r-ctl)] border border-line-strong p-0.5">
      {options.map(([k, name]) => <button key={k} type="button" aria-pressed={k === value} onClick={() => onChange(k)}
        className={`h-8 cursor-pointer rounded-[4px] px-3 text-label ${k === value ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{name}</button>)}
    </div>
  );
}

/** The daily volatility of one stored series as GARCH(1,1) sees it. Folded away where the tab has a live reading. */
export function GarchPanel({ market, symbol }: { market: string; symbol: string }) {
  const stored = <GarchStored market={market} symbol={symbol} />;
  return hasLive(market, symbol) ? <More label="GARCH history from stored days">{stored}</More> : stored;
}

function GarchStored({ market, symbol }: { market: string; symbol: string }) {
  const { data, error } = useSeries<GarchView>("/api/markets/garch?" + new URLSearchParams({ market, symbol, ahead: "60" }));
  return (
    <section className="space-y-8" aria-label="GARCH volatility from past days">
      {error ? <ErrorNote>{error}</ErrorNote> : data ? <Drawn v={data} /> : <p className="hint" role="status">Reading past days and fitting GARCH.</p>}
    </section>
  );
}

function Drawn({ v }: { v: GarchView }) {
  const [months, setMonths] = useState<string>("6");
  const [limit, setLimit] = useState(() => Number(v.flat.toFixed(2)));
  const [move, setMove] = useState(() => -Math.round(3 * v.flat * 2) / 2);
  const from = firstShown(v.dates, Number(months));
  const cut = useMemo(() => {
    const dates = v.dates.slice(from), sigma = v.sigma.slice(from), moves = v.slots.moves.slice(from);
    const bars: Bars = {
      values: moves.map((d) => d.map((m) => (m == null ? null : Math.abs(m)))), colors: ["calm", "storm"],
      tone: (i) => (sigma[i] > v.flat ? 1 : 0), line: sigma.map((s) => s * v.slot_share),
    };
    return { dates, sigma, moves, bars, returns: v.returns.slice(from) };
  }, [v, from]);
  const { fit, slots } = v;
  const high = cut.sigma.filter((s) => s > v.flat).length;
  const misses = cut.returns.map((r, i) => (Math.abs(r - v.mean) > v.band * v.flat ? i : -1)).filter((i) => i >= 0), bunched = misses.filter((i) => cut.sigma[i] > v.flat).length;
  const recent = [
    ...v.dates.slice(-RECENT).map((d, k) => ({ name: WEEKDAY[new Date(d + "T00:00:00Z").getUTCDay()], label: day(d), sigma: v.sigma.slice(-RECENT)[k] })),
    { name: "Next", label: "The next session", sigma: v.next },
  ];
  const over = recent.filter((d) => d.sigma > limit).length, size = Math.min(1, limit / v.next);
  const base = v.ahead, shocked = afterMove(v, move, base.length);
  const lasting = fit.half_life > 250 ? "More than a year" : `${fit.half_life.toFixed(0)} ${v.year === 365 ? "days" : "sessions"}`;
  const c = v.checked;

  return <>
    <div className="space-y-4">
      <HeldBack last={v.last} from={v.locked_from} />
      <Verdict bad={false}>{garchHeadline(v)}</Verdict>
      <Metrics items={[
        ...(v.har != null ? [{ label: "Usual move, next session (HAR)", value: `±${v.har.toFixed(2)}%`, note: `±${price((v.close * v.har) / 100)} on a close of ${price(v.close)}` }] : []),
        { label: "Usual move, next session (GARCH)", value: `±${v.next.toFixed(2)}%`, note: `±${price((v.close * v.next) / 100)} on a close of ${price(v.close)}` },
        { label: "Bad day, 1 in 20", value: `−${(v.loss * v.next - v.mean).toFixed(2)}%`, note: "Value at risk for the next session" },
        { label: "Volatility a year", value: `${(v.next * Math.sqrt(v.year)).toFixed(1)}%`, note: `${v.year} days a year, to compare with IV` },
        { label: "Average volatility", value: `${v.flat.toFixed(2)}%`, note: `A day, over ${v.dates.length} days` },
        { label: "Half of a shock is gone in", value: lasting, note: `α + β = ${fit.persistence.toFixed(3)}` },
      ]} />
      <p className="hint">Fitted on {v.dates.length} daily moves, {day(v.first)} to {day(v.last)}.{v.locked_from ? ` It stops there because days from ${day(v.locked_from)} are held back for a final test.` : " Today is not in it."}</p>
    </div>

    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-figure font-semibold">Calm and high volatility days</h2>
        <Choice label="Days shown" options={PERIODS} value={months} onChange={setMonths} />
      </div>
      <Key items={[{ color: "text-calm", name: "Calm days" }, { color: "text-storm", name: "High volatility days" }, { color: "text-text", line: true, name: "GARCH forecast" }]} />
      <Bars3D title="Move sizes in each part of each day, with the GARCH forecast" bars={cut.bars} size={BOX} start={START}
        names={["Trading days", "Time of day", "Move size"]} unit="%"
        xTicks={monthTicks(cut.dates)} yTicks={slots.from.flatMap((text, k) => (k % Math.ceil(slots.from.length / 5) === 0 ? [{ k, text }] : []))}
        read={(i, j) => `${day(cut.dates[i])}, ${slots.from[j]} to ${slots.to[j]}: moved ${cut.moves[i][j]!.toFixed(2)}%. GARCH for that day: ±${cut.sigma[i].toFixed(2)}%, ${cut.sigma[i] > v.flat ? "high volatility" : "calm"}.`}
        hint="Point at a bar to read it. Drag to turn it." />
      <Note>Each bar is {slots.minutes} minutes of real trading: how far the price moved, up or down. A day is orange when its GARCH forecast was above the {v.flat.toFixed(2)}% average. That was {high} of these {cut.dates.length} days. The line is the daily forecast scaled to the size of one bar. Overnight gaps are in the forecast but have no bar.</Note>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">Is one volatility enough?</h2>
      <Bands dates={cut.dates} returns={cut.returns} sigma={cut.sigma} flat={v.flat} mean={v.mean} band={v.band} />
      <Note>On a bell curve about 1 day in 22 falls outside a two sigma band. {misses.length > 0 && `${bunched} of the ${misses.length} misses of the constant band came on high volatility days, which were ${high} of the ${cut.dates.length}. `} The GARCH band widens after a large move and narrows when the market is quiet. The model&apos;s settings were fitted on all these days, so this picture flatters it. The fair test is at the bottom of the page.</Note>
    </div>

    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-figure font-semibold">The next session against your risk limit</h2>
        <label className="field">Risk limit, % a day
          <input className="input num !w-28" type="number" min="0.01" max="50" step="0.05" defaultValue={limit} onChange={(e) => { const n = Number(e.target.value); if (n > 0 && n <= 50) setLimit(n); }} />
        </label>
      </div>
      <Key items={[{ color: "text-calm", name: "Forecast within the limit" }, { color: "text-storm", name: "Over the limit" }, { color: "text-text", line: true, dash: true, name: "Your limit" }]} />
      <LimitPlot days={recent} limit={limit} />
      <LiveLine>{over} of these {recent.length} days were over {limit.toFixed(2)}%. To keep the next session&apos;s risk at your limit, hold {size >= 1 ? "your full size" : `${Math.round(size * 100)}% of your full size`}. The limit starts at this instrument&apos;s own average, and it is yours to change. Smaller size cuts risk. It does not add an edge.</LiveLine>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">The whole model in one line</h2>
      <Equation v={v} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-3">
        <label className="flex min-w-64 grow items-center gap-3 text-body">If the next session moves
          <input type="range" className="min-w-0 max-w-md grow accent-accent" min={-Math.ceil(6 * v.flat)} max={Math.ceil(6 * v.flat)} step="0.5" value={move} onChange={(e) => setMove(Number(e.target.value))} />
          <span className="num w-14 text-right font-semibold">{move > 0 ? "+" : ""}{move.toFixed(1)}%</span>
        </label>
      </div>
      <Key items={[{ color: "text-calm", line: true, name: "Forecast from today" }, { color: "text-storm", line: true, name: `After a ${move > 0 ? "+" : ""}${move.toFixed(1)}% day` }, { color: "text-mute", line: true, dash: true, name: `Long run level, ${fit.long_run.toFixed(2)}%` }]} />
      <DecayPlot base={base} shocked={shocked} long={fit.long_run} />
      <Note>After a {move.toFixed(1)}% day the forecast for the day after goes from {(base[1] ?? v.next).toFixed(2)}% to {shocked[1].toFixed(2)}%, then settles. This version treats a fall and a rise of the same size nearly alike. In stock markets a fall usually lifts volatility more. It also reacts only after the move, so it cannot see an event coming.</Note>
    </div>

    <div className="space-y-3">
      <h2 className="text-figure font-semibold">Did it work on days it had not seen?</h2>
      {c ? <>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Over {c.days} later days</th><th className="text-right">Right answer</th><th className="text-right">GARCH</th><th className="text-right">One constant volatility</th></tr></thead>
            <tbody>
              {([["Days outside the two sigma band", 0.0455, c.garch_outside, c.flat_outside], ["Days worse than the 1 in 20 loss", 0.05, c.garch_loss, c.flat_loss]] as const).map(([name, share, g, f]) => (
                <tr key={name}><td>{name}</td><td className="num text-right">about {Math.round(share * c.days)}</td><td className="num text-right font-semibold">{g}</td><td className="num text-right">{f}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <Note>Here the model was fitted again every 20 days on earlier days only, then scored on the days that followed. The one nearer the right answer sized risk better. With this few days a gap of a handful can be luck.</Note>
      </> : <p className="hint">There are too few past days to hold some back for a fair test. It needs about 270.</p>}
    </div>
  </>;
}

/** The fitted equation with today's numbers under each part. */
function Equation({ v }: { v: GarchView }) {
  const { omega, alpha, beta } = v.fit, last = v.sigma[v.sigma.length - 1], surprise = v.returns[v.returns.length - 1] - v.mean;
  const parts = [
    { sign: "=", sym: "ω", value: omega, times: "", name: "A small constant", why: "It pulls the forecast back to a normal level.", of: omega },
    { sign: "+", sym: "α · ε²", value: alpha, times: `× ${surprise.toFixed(2)}²`, name: "The last surprise", why: "How far the last day moved from the usual.", of: alpha * surprise ** 2 },
    { sign: "+", sym: "β · σ²", value: beta, times: `× ${last.toFixed(2)}²`, name: "The memory", why: "The last forecast carries over.", of: beta * last ** 2 },
  ];
  const total = parts.reduce((s, p) => s + p.of, 0);
  return (
    <div className="grid gap-px overflow-hidden rounded-[var(--r-pane)] border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
      <div className="bg-accent-soft px-4 py-3">
        <div className="text-heading font-semibold text-accent">Next σ²</div>
        <div className="num mt-1 text-figure font-semibold">{v.next.toFixed(2)}² = {(v.next ** 2).toFixed(3)}</div>
        <p className="mt-1 text-label text-dim">The next session&apos;s variance, which is volatility squared.</p>
      </div>
      {parts.map((p) => (
        <div key={p.sym} className="bg-panel px-4 py-3">
          <div className="text-heading font-semibold"><span className="mr-2 text-mute">{p.sign}</span>{p.sym}</div>
          <div className="num mt-1 text-figure font-semibold">{p.value.toFixed(3)} <span className="text-lead font-normal text-dim">{p.times}</span></div>
          <p className="mt-1 text-label text-dim">{p.name}, {Math.round((100 * p.of) / total)}% of the forecast. {p.why}</p>
        </div>
      ))}
    </div>
  );
}
