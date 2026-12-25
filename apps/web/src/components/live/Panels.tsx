"use client";

import { useEffect, useRef, useState } from "react";
import type { Analysis, AnalyzedSlice, Forecast, Level, Row } from "@/lib/live/types";
import { atTheMoney, curveTrust, hestonTrust, mispricings } from "@/lib/live/view";
import { More } from "./More";
import { num, pct01 } from "@/lib/format";
import { Kpi } from "../ui";

const signed = (v: number | null | undefined, dp = 2) => (v == null ? "—" : (v > 0 ? "+" : "") + num(v, dp));
const price = (v: number | null | undefined) => (v == null ? "—" : v >= 100 ? v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : num(v, v >= 1 ? 3 : v >= 0.01 ? 5 : 8));
const vol = (v: number | null | undefined) => (v == null ? "—" : pct01(v, 1));
const whole = (v: number | null | undefined) => (v == null ? "—" : v >= 100 ? Math.round(v).toLocaleString("en-IN") : String(Math.round(v * 100) / 100));
const tone = (v: number | null | undefined) => (v == null || Math.abs(v) < 0.2 ? "text-dim" : v > 0 ? "text-bid" : "text-ask");

/** Calls on the left, puts on the right. Press a strike for its book and Greeks. */
export function ChainTable({ slice, strike, pick, actionable = false }: { slice: AnalyzedSlice; strike: number | null; pick: (k: number) => void; actionable?: boolean }) {
  const [mode, setMode] = useState<"pricing" | "full">("pricing");
  const atm = atTheMoney(slice)?.strike;
  const box = useRef<HTMLDivElement>(null), middle = useRef<HTMLTableRowElement>(null);
  // Open on the money once per expiry, without moving the page or fighting the user's own scrolling.
  useEffect(() => {
    const view = box.current, row = middle.current;
    if (view && row) view.scrollTop = row.offsetTop - view.clientHeight / 2;
  }, [slice.expiry]);
  const call = (r: Row) => (
    <>
      <td className="num">{whole(r.call?.oi)}</td>
      <td className={`num ${tone(r.call?.imbalance)}`}>{signed(r.call?.imbalance)}</td>
      <td className="num">{signed(r.call?.delta)}</td>
      <td className="num">{vol(r.call?.iv)}</td>
      <td className="num">{price(r.call?.bid)}</td>
      <td className="num">{price(r.call?.ask)}</td>
    </>
  );
  const put = (r: Row) => (
    <>
      <td className="num">{price(r.put?.bid)}</td>
      <td className="num">{price(r.put?.ask)}</td>
      <td className="num">{vol(r.put?.iv)}</td>
      <td className="num">{signed(r.put?.delta)}</td>
      <td className={`num ${tone(r.put?.imbalance)}`}>{signed(r.put?.imbalance)}</td>
      <td className="num">{whole(r.put?.oi)}</td>
    </>
  );
  const heads = ["OI", "Imbalance", "Delta", "IV", "Bid", "Ask"];
  const flagged = new Set(actionable ? mispricings(slice).beyond.map((r) => r.strike) : []);
  const pricingRow = (r: Row) => {
    const q = r.otm === "C" ? r.call : r.put;
    // The gap and its reading come from one run of the curve fit. Bid, ask and mid may be newer than that.
    const mid = q?.mid, diff = r.fair?.mispricing;
    const inside = diff != null && r.fair?.beyond_spread === false;
    const assessment = !actionable ? "Curve read unavailable" : diff == null ? "No reliable comparison" : inside ? "Within the quoted spread" : !flagged.has(r.strike) ? "Near the curve" : diff > 0 ? "Market above curve" : "Market below curve";
    return <tr key={r.strike} ref={r.strike === atm ? middle : undefined} className={r.strike === strike ? "bg-raise" : r.strike === atm ? "bg-line-soft" : ""}>
      <td className="whitespace-nowrap">{r.otm === "C" ? "Call" : "Put"}</td>
      <td className="text-center"><button type="button" className="num font-medium underline-offset-2 hover:underline" aria-pressed={r.strike === strike} onClick={() => pick(r.strike)}>{r.strike}</button></td>
      <td className="num">{price(q?.bid)}</td><td className="num">{price(q?.ask)}</td><td className="num">{price(mid)}</td>
      <td className="num">{price(r.fair?.price)}</td><td className={`num ${flagged.has(r.strike) ? "text-caution" : "text-mute"}`}>{signed(diff, Math.abs(diff ?? 0) >= 1 ? 2 : 5)}</td>
      <td className={flagged.has(r.strike) ? "text-caution" : "text-dim"}>{assessment}</td>
      <td className="num">{vol(q?.iv)}</td><td className="num">{vol(r.fair?.iv)}</td>
    </tr>;
  };
  return (
    <div ref={box} className="table-scroll relative max-h-[32rem] overflow-auto rounded-[var(--r-pane)] border border-line bg-panel">
      <div className="sticky top-0 left-0 z-20 flex items-center justify-between gap-2 border-b border-line bg-panel px-3 py-2"><span className="text-xs text-dim">{mode === "pricing" ? "OTM pricing view" : "Full option chain"}</span><div className="flex gap-1" role="group" aria-label="Chain view">{(["pricing", "full"] as const).map((m) => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`rounded-[4px] px-2 py-1 text-label ${mode === m ? "bg-raise text-text" : "text-dim hover:text-text"}`}>{m === "pricing" ? "Pricing" : "Full chain"}</button>)}</div></div>
      <table className="table text-xs [&_td]:px-2 [&_th]:px-2 [&_th]:static! [&_thead]:sticky [&_thead]:top-[41px] [&_thead]:z-10 [&_thead]:bg-panel">
        {mode === "pricing" ? <><thead><tr>{["OTM side", "Strike", "Bid", "Ask", "Mid", "Fair price", "Gap at fit", "Assessment", "IV", "Curve IV"].map((h) => <th key={h} className={h === "OTM side" || h === "Assessment" ? "" : "text-right"}>{h}</th>)}</tr></thead><tbody>{slice.rows.map(pricingRow)}</tbody></> : <>
        <thead>
          <tr><th colSpan={6} className="text-center">Calls</th><th /><th colSpan={6} className="text-center">Puts</th><th colSpan={2} className="text-center">Fair curve</th></tr>
          <tr>
            {heads.map((h) => <th key={"c" + h} className="text-right">{h}</th>)}
            <th className="text-center">Strike</th>
            {[...heads].reverse().map((h) => <th key={"p" + h} className="text-right">{h}</th>)}
            <th className="text-right">Curve price</th>
            <th className="text-right">Market less curve</th>
          </tr>
        </thead>
        <tbody>
          {slice.rows.map((r) => (
            <tr key={r.strike} ref={r.strike === atm ? middle : undefined} className={r.strike === strike ? "bg-raise" : r.strike === atm ? "bg-line-soft" : ""}>
              {call(r)}
              <td className="text-center">
                <button type="button" className="num font-medium underline-offset-2 hover:underline" aria-pressed={r.strike === strike} onClick={() => pick(r.strike)}>{r.strike}</button>
              </td>
              {put(r)}
              <td className="num">{price(r.fair?.price)}</td>
              <td className={`num ${flagged.has(r.strike) ? "text-caution" : "text-mute"}`}>{signed(r.fair?.mispricing, 5)}</td>
            </tr>
          ))}
        </tbody>
        </>}
      </table>
    </div>
  );
}

function Book({ title, depth }: { title: string; depth?: Level[] }) {
  if (!depth?.length) return <p className="hint">{title}: no five level book has arrived for this strike.</p>;
  const most = Math.max(...depth.flatMap((r) => [r[1], r[3]]), 1);
  return (
    <div className="table-wrap">
      <table className="table">
        <caption className="px-3 py-2 text-left font-medium">{title}</caption>
        <thead><tr>{["Bid size", "Bid", "Ask", "Ask size"].map((h) => <th key={h} className="text-right">{h}</th>)}</tr></thead>
        <tbody>
          {depth.map(([bid, bidSize, ask, askSize], i) => (
            <tr key={i}>
              <td className="num" style={{ background: `linear-gradient(to left,color-mix(in srgb,var(--color-bid) 18%,transparent) ${pct01(bidSize / most)},transparent 0)` }}>{whole(bidSize)}</td>
              <td className="num">{bid ? price(bid) : "—"}</td>
              <td className="num">{ask ? price(ask) : "—"}</td>
              <td className="num" style={{ background: `linear-gradient(to right,color-mix(in srgb,var(--color-ask) 18%,transparent) ${pct01(askSize / most)},transparent 0)` }}>{whole(askSize)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StrikeDetail({ row, books }: { row: Row; books: { C?: Level[]; P?: Level[] } }) {
  return (
    <section className="panel space-y-4">
      <h3 className="font-semibold">Strike {row.strike}</h3>
      <div className="grid gap-4 md:grid-cols-2">
        <Book title="Call book" depth={books.C} />
        <Book title="Put book" depth={books.P} />
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr>{["", "IV", "Delta", "Gamma", "Theta a day", "Vega a vol point", "Book imbalance"].map((h) => <th key={h} className="text-right">{h}</th>)}</tr></thead>
          <tbody>
            {(["call", "put"] as const).map((side) => {
              const q = row[side];
              return (
                <tr key={side}>
                  <td className="capitalize">{side}</td>
                  <td className="num">{vol(q?.iv)}</td>
                  <td className="num">{signed(q?.delta, 3)}</td>
                  <td className="num">{q?.gamma == null ? "—" : q.gamma.toPrecision(3)}</td>
                  <td className="num">{signed(q?.theta)}</td>
                  <td className="num">{price(q?.vega)}</td>
                  <td className="num">{q?.imbalance == null ? "—" : `${signed(q.imbalance)} (${q.levels} level${q.levels === 1 ? "" : "s"})`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="hint">Delta and gamma are to the forward implied by the options. Theta holds the forward still.</p>
    </section>
  );
}

const W = 1000, H = 260;

/** Market IV at each strike against the fair curve. */
export function Smile({ slice }: { slice: AnalyzedSlice }) {
  const market = slice.rows.filter((r) => r.iv != null).map((r) => [r.strike, r.iv!] as const);
  const model = slice.rows.filter((r) => r.fair?.iv != null).map((r) => [r.strike, r.fair!.iv!] as const);
  if (market.length < 2) return <p className="hint">The smile needs two or more strikes with a two sided quote.</p>;
  const xs = market.map((p) => p[0]), ys = [...market, ...model.filter(([k]) => k >= market[0][0] && k <= market.at(-1)![0])].map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const x = (k: number) => (W * (k - x0)) / (x1 - x0 || 1);
  const y = (v: number) => H - 12 - ((H - 24) * (v - y0)) / (y1 - y0 || 1);
  const line = model.filter(([k]) => k >= x0 && k <= x1).map(([k, v], i) => `${i ? "L" : "M"}${x(k)},${y(v)}`).join(" ");
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="flex flex-wrap justify-between gap-2">
        <span className="font-medium">Volatility smile</span>
        <span className="text-xs text-dim">● market · ─ fair curve · ┊ forward</span>
      </figcaption>
      <div className="flex gap-2">
        <div className="num flex flex-col justify-between text-xs text-mute"><span>{pct01(y1)}</span><span>{pct01(y0)}</span></div>
        <svg className="h-64 min-w-0 grow overflow-visible" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Implied volatility by strike">
          {[12, H / 2, H - 12].map((v) => <line key={v} x2={W} y1={v} y2={v} className="stroke-line [stroke-dasharray:2_3]" />)}
          {slice.forward >= x0 && slice.forward <= x1 && <line x1={x(slice.forward)} x2={x(slice.forward)} y2={H} className="stroke-mute" strokeDasharray="4 6" vectorEffect="non-scaling-stroke" />}
          <path d={line} className="stroke-second" strokeWidth="1.5" fill="none" vectorEffect="non-scaling-stroke" />
          {market.map(([k, v]) => (
            <line key={k} x1={x(k)} x2={x(k)} y1={y(v)} y2={y(v)} className="stroke-accent" strokeWidth="7" strokeLinecap="round" vectorEffect="non-scaling-stroke">
              <title>{`${k}: ${pct01(v, 2)}`}</title>
            </line>
          ))}
        </svg>
      </div>
      <div className="num flex justify-between text-xs text-mute"><span>{x0}</span><span>{x1}</span></div>
    </figure>
  );
}

/** One bar per strike for calls and for puts: up is more size bid, down is more size offered. */
export function ImbalanceBars({ slice }: { slice: AnalyzedSlice }) {
  const rows = slice.rows.filter((r) => r.call?.imbalance != null || r.put?.imbalance != null);
  if (!rows.length) return <p className="hint">No book sizes have arrived yet.</p>;
  return (
    <figure className="min-w-0 space-y-3">
      <figcaption className="font-medium">Book imbalance by strike</figcaption>
      {(["call", "put"] as const).map((side) => (
        <div key={side}>
          <div className="text-xs capitalize text-dim">{side}s</div>
          <svg viewBox={`0 0 ${rows.length * 10} 100`} preserveAspectRatio="none" className="h-20 w-full bg-desk" role="img" aria-label={`${side} book imbalance by strike`}>
            <line x2={rows.length * 10} y1="50" y2="50" className="stroke-line-strong" />
            {rows.map((r, i) => {
              const v = r[side]?.imbalance;
              return v == null ? null : (
                <rect key={r.strike} x={i * 10 + 1} width="8" y={50 - 50 * Math.max(v, 0)} height={50 * Math.abs(v)} className={v > 0 ? "fill-bid" : "fill-ask"}>
                  <title>{`${r.strike}: ${signed(v)}`}</title>
                </rect>
              );
            })}
          </svg>
        </div>
      ))}
      <div className="num flex justify-between text-xs text-mute"><span>{rows[0].strike}</span><span>{rows.at(-1)!.strike}</span></div>
      <p className="hint">(bid size − ask size) ÷ (bid size + ask size), over five levels where the book was read and the best level elsewhere. Whether it predicts the next move has not been tested here.</p>
    </figure>
  );
}

export function FitPanel({ analysis, slice, actionable = curveTrust(slice).ok }: { analysis: Analysis; slice: AnalyzedSlice; actionable?: boolean }) {
  const fit = analysis.heston, trust = curveTrust(slice), { beyond } = mispricings(slice);
  return (
    <section className="panel space-y-3">
      <h3 className="font-semibold">Gaps from the fair curve</h3>
      {slice.curve && <p className="hint">A smooth curve through this expiry’s {slice.curve.quotes} quotes. It typically sits {num(slice.curve.rmse_vol_points)} vol points from them.</p>}
      <p className={`hint ${trust.ok ? "" : "text-caution"}`}>{trust.why}</p>
      {actionable && trust.ok && beyond.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{["Strike", "Option", "Market less curve", "In vol points"].map((h) => <th key={h} className={h === "Option" ? "" : "text-right"}>{h}</th>)}</tr></thead>
            <tbody>
              {beyond.slice(0, 8).map((r) => (
                <tr key={r.strike}>
                  <td className="num">{r.strike}</td>
                  <td>{r.otm === "C" ? "Call" : "Put"}</td>
                  <td className="num">{signed(r.fair!.mispricing)}</td>
                  <td className="num">{signed(r.fair!.iv_points)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">The curve is fitted to these same quotes, so a gap says one quote is out of line with its neighbours. It is not a forecast, and it has not been tested for profit after costs.</p>
      <More label="Heston numbers, used by Monte Carlo">
      {fit && (
        <>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Kpi label="Spot vol √v0" value={pct01(Math.sqrt(fit.params.v0))} />
            <Kpi label="Long run vol √θ" value={pct01(Math.sqrt(fit.params.theta))} />
            <Kpi label="Reversion κ" value={num(fit.params.kappa)} />
            <Kpi label="Vol of vol ξ" value={num(fit.params.xi)} />
            <Kpi label="Correlation ρ" value={num(fit.params.rho)} />
            <Kpi label="Fit error" value={num(fit.rmse_vol_points) + " pts"} note={`${fit.quotes} quotes, ${fit.expiries} expir${fit.expiries === 1 ? "y" : "ies"}`} />
          </div>
          {Math.abs(fit.params.rho) >= 0.1 && <p className="hint">ρ is {fit.params.rho < 0 ? "negative: these prices expect volatility to rise when the price falls." : "positive: these prices expect volatility to rise when the price rises."}</p>}
          {fit.at_bound.length > 0 && <p className="hint text-caution">{fit.at_bound.join(", ")} hit the edge of the allowed range, so read the parameters as a curve fit, not as facts about the market.</p>}
          {fit.expiries === 1 && <p className="hint">For one expiry, the fit holds κ at 3 and θ at the square of ATM volatility. One smile tells us little about long-term variance.</p>}
        </>
      )}
      <p className="hint">{hestonTrust(analysis, slice).why}</p>
      </More>
    </section>
  );
}

/** The option market's volatility beside the one past closes point to, for the same expiry. */
export function GarchAgainstIv({ forecast, slice, yearDays }: { forecast: Forecast; slice: AnalyzedSlice; yearDays: 252 | 365 }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Kpi label="GARCH volatility to expiry" value={pct01(forecast.vol_to_expiry)} note={`${num(forecast.days_left, 1)} ${yearDays === 252 ? "trading days" : "days"} left, on IV's calendar clock`} />
      <Kpi label="Option market, ATM IV" value={vol(slice.atm_iv)} />
      <Kpi label="IV less GARCH" value={slice.atm_iv == null ? "—" : `${signed((slice.atm_iv - forecast.vol_to_expiry) * 100)} points`} />
    </div>
  );
}

export function ForecastPanel({ forecast, slice, closesNote, yearDays }: { forecast: Forecast; slice: AnalyzedSlice; closesNote: string; yearDays: 252 | 365 }) {
  const { models, edges } = forecast;
  const [heston, setHeston] = useState(false);
  const tallest = Math.max(...Object.values(models).flatMap((m) => m.histogram), 1e-9);
  const names = (Object.keys(models) as ("garch" | "heston")[]).filter((n) => n === "garch" || heston);
  const label = { garch: "GARCH", heston: "Heston" };
  const rows = forecast.strikes.map((k, i) => {
    const row = slice.rows.find((r) => r.strike === k);
    const side = row ? (k >= slice.forward ? row.call : row.put) : null;
    return { k, i, right: k >= slice.forward ? "Call" : "Put", market: side?.mid ?? null };
  });
  return (
    <section className="panel space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Simulated prices at expiry, {slice.expiry.slice(0, 10)}</h3>
        {models.heston && <label className="flex items-center gap-2 text-sm text-dim"><input type="checkbox" checked={heston} onChange={(e) => setHeston(e.target.checked)} />More: show Heston too</label>}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {names.map((name) => {
          const m = models[name]!;
          return (
            <figure key={name} className="min-w-0 space-y-2">
              <figcaption className="text-sm font-medium">{label[name]}: where it could finish</figcaption>
              <div className="flex h-44 items-end gap-px border-b border-line">
                {m.histogram.map((h, i) => <div key={i} className={`flex-1 ${edges[i] >= slice.forward * 0.9999 ? "bg-gain" : "bg-loss"}`} style={{ height: pct01(h / tallest, 2) }} title={`${price(edges[i])} to ${price(edges[i + 1])}: ${pct01(h, 1)}`} />)}
              </div>
              <div className="num flex justify-between text-xs text-mute"><span>{price(edges[0])}</span><span>Forward {price(slice.forward)}</span><span>{price(edges.at(-1))}</span></div>
              <p className="num text-xs text-dim">5% {price(m.percentiles["5"])} · middle {price(m.percentiles["50"])} · 95% {price(m.percentiles["95"])}</p>
              <p className="text-sm">9 in 10 simulated paths finish between {price(m.percentiles["5"])} and {price(m.percentiles["95"])} at expiry.</p>
            </figure>
          );
        })}
      </div>
      <div className="table-scroll max-h-72 overflow-auto rounded-[var(--r-pane)] border border-line">
        <table className="table">
          <thead>
            <tr>
              <th className="text-right">Strike</th><th>Option</th><th className="text-right">Market mid</th>
              {names.map((n) => <th key={n} className="text-right">{label[n]} value</th>)}
              {names.map((n) => <th key={n + "p"} className="text-right">{label[n]} chance above</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ k, i, right, market }) => (
              <tr key={k}>
                <td className="num">{k}</td><td>{right}</td><td className="num">{price(market)}</td>
                {names.map((n) => <td key={n} className="num">{price(models[n]!.value[i])} ± {price(2 * models[n]!.value_error[i])}</td>)}
                {names.map((n) => <td key={n + "p"} className="num">{pct01(models[n]!.above[i])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint">
        {forecast.paths.toLocaleString("en-IN")} paths per model. Bins use log prices, with tails included in the end bins. GARCH(1,1) with normal shocks, fitted to {closesNote}, with no drift: its value says what an option is worth if that volatility comes true.
        {heston && "Heston values use the parameters fitted to the market above, so they should sit near the market price. "} {yearDays === 252 ? "Exchange holidays are not counted." : ""} Neither model knows about events ahead.
      </p>
    </section>
  );
}
