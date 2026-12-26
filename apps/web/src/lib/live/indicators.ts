import type { SessionBar } from "./sessionBars";

export type VwapPoint = { at: number; vwap: number; sd: number; day: string };

/**
 * Volume weighted average price since the start of each session, on the typical price (high + low + close) / 3,
 * with the volume weighted standard deviation around it. Sessions with no volume give no points.
 */
export function vwap(bars: SessionBar[], dayOf: (at: number) => string): VwapPoint[] {
  const out: VwapPoint[] = [];
  let day = "", volume = 0, sum = 0, squares = 0;
  for (const b of bars) {
    const d = dayOf(b.at);
    if (d !== day) { day = d; volume = sum = squares = 0; }
    const typical = (b.high + b.low + b.close) / 3, v = b.volume ?? 0;
    volume += v;
    sum += typical * v;
    squares += typical * typical * v;
    if (volume <= 0) continue;
    const mean = sum / volume;
    out.push({ at: b.at, vwap: mean, sd: Math.sqrt(Math.max(0, squares / volume - mean * mean)), day });
  }
  return out;
}

export type Profile = { low: number; step: number; volumes: number[]; poc: number; vah: number; val: number; total: number };

/**
 * Volume at each price. A bar's volume is spread evenly over its own range, so this is an estimate: the exact price
 * of each trade is not in a candle. The value area is the 70% of volume grown outwards from the busiest price.
 */
export function volumeProfile(bars: SessionBar[], rows = 48): Profile | null {
  const traded = bars.filter((b) => (b.volume ?? 0) > 0);
  if (!traded.length) return null;
  const low = Math.min(...traded.map((b) => b.low)), high = Math.max(...traded.map((b) => b.high));
  const step = (high - low) / rows || 1;
  const volumes = new Array<number>(rows).fill(0);
  const row = (price: number) => Math.min(rows - 1, Math.max(0, Math.floor((price - low) / step)));
  for (const b of traded) {
    const v = b.volume!, range = b.high - b.low;
    if (!range) { volumes[row(b.close)] += v; continue; }
    for (let i = row(b.low); i <= row(b.high); i++) {
      const overlap = Math.min(b.high, low + (i + 1) * step) - Math.max(b.low, low + i * step);
      if (overlap > 0) volumes[i] += (v * overlap) / range;
    }
  }
  const total = volumes.reduce((a, b) => a + b, 0);
  const busiest = volumes.indexOf(Math.max(...volumes));
  let from = busiest, to = busiest, held = volumes[busiest];
  while (held < 0.7 * total && (from > 0 || to < rows - 1)) {
    const below = from > 0 ? volumes[from - 1] : -1, above = to < rows - 1 ? volumes[to + 1] : -1;
    if (above >= below) held += volumes[++to];
    else held += volumes[--from];
  }
  return { low, step, volumes, total, poc: low + (busiest + 0.5) * step, vah: low + (to + 1) * step, val: low + from * step };
}

/** Exponential moving average of the closes, started on the first close. */
export function ema(closes: number[], length: number): number[] {
  const k = 2 / (length + 1);
  const out: number[] = [];
  for (const c of closes) out.push(out.length ? out[out.length - 1] + k * (c - out[out.length - 1]) : c);
  return out;
}

/** The index's bars with the volume of its future, minute for minute. An index itself has no traded volume. */
export function withVolume(bars: SessionBar[], future: SessionBar[]): SessionBar[] {
  if (!future.length) return bars;
  const at = new Map(future.map((b) => [b.at, b.volume ?? 0]));
  return bars.map((b) => (at.get(b.at) ? { ...b, volume: at.get(b.at) } : b));
}

/** Wilder's RSI over `length` closes. Undefined until `length` changes have been seen. */
export function rsi(closes: number[], length = 14): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(closes.length).fill(undefined);
  let gain = 0, loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1], up = Math.max(d, 0), down = Math.max(-d, 0);
    if (i <= length) {
      gain += up / length; loss += down / length;
      if (i < length) continue;
    } else {
      gain = (gain * (length - 1) + up) / length; loss = (loss * (length - 1) + down) / length;
    }
    out[i] = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** Wilder's average true range over `length` bars. Undefined until `length` bars have been seen. */
export function atr(bars: { high: number; low: number; close: number }[], length = 14): (number | undefined)[] {
  const out: (number | undefined)[] = new Array(bars.length).fill(undefined);
  let avg = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], prev = bars[i - 1]?.close;
    const tr = prev == null ? b.high - b.low : Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
    if (i < length) { avg += tr / length; if (i === length - 1) out[i] = avg; continue; }
    avg = (avg * (length - 1) + tr) / length;
    out[i] = avg;
  }
  return out;
}

/** Bollinger bands: the `length` close average and `k` population deviations either side. */
export function bollinger(closes: number[], length = 20, k = 2): { mid?: number; up?: number; down?: number }[] {
  return closes.map((_, i) => {
    if (i < length - 1) return {};
    const w = closes.slice(i - length + 1, i + 1), mid = w.reduce((a, b) => a + b, 0) / length;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - mid) ** 2, 0) / length);
    return { mid, up: mid + k * sd, down: mid - k * sd };
  });
}

/** The high and low of a session's first `minutes`, once that time has passed. */
export function openingRange(today: SessionBar[], minutes = 15): { high: number; low: number } | null {
  if (!today.length) return null;
  const end = today[0].at + minutes * 60_000, inside = today.filter((b) => b.at < end);
  if (!inside.length || today.at(-1)!.at < end - 60_000) return null;
  return { high: Math.max(...inside.map((b) => b.high)), low: Math.min(...inside.map((b) => b.low)) };
}
