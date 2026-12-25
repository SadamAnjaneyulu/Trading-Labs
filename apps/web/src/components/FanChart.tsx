import { ticks } from "@/lib/ticks";

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: Math.abs(n) < 10 ? 4 : Math.abs(n) < 1000 ? 2 : 0 });

/** The spread of many simulated paths: a band from the low to the high edge, the middle path, and what really happened. */
export function FanChart({ title, low, mid, high, inner, actual, start, end }: {
  title: string; low: number[]; mid: number[]; high: number[]; inner?: [number[], number[]]; actual?: number[]; start: string; end: string;
}) {
  const all = [...low, ...high, ...(actual ?? [])];
  const max = Math.max(...all), min = Math.min(...all), pad = (max - min) * 0.05 || 1, top = max + pad, bottom = min - pad;
  const x = (i: number) => (1000 * i) / Math.max(1, mid.length - 1);
  const y = (v: number) => (100 * (top - v)) / (top - bottom);
  const line = (v: number[]) => v.map((n, i) => `${i ? "L" : "M"}${x(i)},${y(n)}`).join("");
  const band = (a: number[], b: number[]) => `${line(a)}${b.map((n, i) => `L${x(i)},${y(n)}`).reverse().join("")}Z`;
  const marks = ticks(bottom, top);
  return (
    <figure className="min-w-0 space-y-2">
      <figcaption className="text-title font-semibold">{title}</figcaption>
      <div className="flex gap-3">
        <svg className="h-64 min-w-0 grow" viewBox="0 0 1000 100" preserveAspectRatio="none" role="img" aria-label={title}>
          {marks.map((v) => <line key={v} x2="1000" y1={y(v)} y2={y(v)} className="stroke-line [stroke-dasharray:2_3]" vectorEffect="non-scaling-stroke" />)}
          <path d={band(high, low)} className="fill-accent-soft" />
          {inner && <path d={band(inner[1], inner[0])} className="fill-accent" fillOpacity="0.18" />}
          <path d={line(mid)} className="stroke-accent" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          {actual && <path d={line(actual)} className="stroke-text" fill="none" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        </svg>
        <div className="num relative w-[5.5rem] flex-none text-caption text-mute">{marks.map((v) => <span key={v} className="absolute left-0 -translate-y-1/2" style={{ top: `${y(v)}%` }}>{fmt(v)}</span>)}</div>
      </div>
      <div className="num flex justify-between pr-[6.25rem] text-caption text-mute"><span>{start}</span><span>{end}</span></div>
    </figure>
  );
}
