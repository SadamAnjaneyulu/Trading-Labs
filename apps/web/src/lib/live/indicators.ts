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

/** Simple average of the last `length` values. Undefined until there are that many. */
export function sma(values: number[], length: number): (number | undefined)[] {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= length) sum -= values[i - length];
    return i >= length - 1 ? sum / length : undefined;
  });
}

/** MACD: the fast average less the slow one, its signal average and the gap between them. */
export function macd(closes: number[], fast = 12, slow = 26, signal = 9): { macd?: number; signal?: number; hist?: number }[] {
  const a = ema(closes, fast), b = ema(closes, slow);
  const line = closes.map((_, i) => a[i] - b[i]);
  const smooth = ema(line.slice(slow - 1), signal);
  return closes.map((_, i) => {
    if (i < slow - 1) return {};
    if (i < slow + signal - 2) return { macd: line[i] };
    const s = smooth[i - slow + 1];
    return { macd: line[i], signal: s, hist: line[i] - s };
  });
}

/**
 * Supertrend: a trailing line `times` average true ranges from the middle of the bar. It sits under prices while the
 * trend is up and over them while it is down, and changes side when a bar closes through it.
 */
export function supertrend(bars: { high: number; low: number; close: number }[], length = 10, times = 3): ({ value: number; up: boolean } | undefined)[] {
  const range = atr(bars, length);
  const out: ({ value: number; up: boolean } | undefined)[] = new Array(bars.length).fill(undefined);
  let upper = 0, lower = 0, up = true, started = false;
  for (let i = 0; i < bars.length; i++) {
    const r = range[i];
    if (r == null) continue;
    const b = bars[i], mid = (b.high + b.low) / 2, above = mid + times * r, below = mid - times * r;
    if (!started) { upper = above; lower = below; up = b.close >= mid; started = true; }
    else {
      const before = bars[i - 1].close;
      upper = above < upper || before > upper ? above : upper;
      lower = below > lower || before < lower ? below : lower;
      up = up ? b.close >= lower : b.close > upper;
    }
    out[i] = { value: up ? lower : upper, up };
  }
  return out;
}

/** Slow stochastic: where the close sits in the range of the last `length` bars, averaged, and that average averaged. */
export function stochastic(bars: { high: number; low: number; close: number }[], length = 14, smoothK = 3, smoothD = 3): { k?: number; d?: number }[] {
  const raw = bars.map((b, i) => {
    if (i < length - 1) return undefined;
    let high = -Infinity, low = Infinity;
    for (let j = i - length + 1; j <= i; j++) { high = Math.max(high, bars[j].high); low = Math.min(low, bars[j].low); }
    return high === low ? 50 : (100 * (b.close - low)) / (high - low);
  });
  const average = (values: (number | undefined)[], n: number) => values.map((_, i) => {
    if (i < n - 1) return undefined;
    let sum = 0;
    for (let j = i - n + 1; j <= i; j++) { const v = values[j]; if (v == null) return undefined; sum += v; }
    return sum / n;
  });
  const k = average(raw, smoothK), d = average(k, smoothD);
  return bars.map((_, i) => ({ k: k[i], d: d[i] }));
}

/** Wilder's ADX with +DI and −DI. ADX says how strong a trend is, not which way it goes. */
export function adx(bars: { high: number; low: number; close: number }[], length = 14): { adx?: number; plus?: number; minus?: number }[] {
  const out: { adx?: number; plus?: number; minus?: number }[] = bars.map(() => ({}));
  let range = 0, plus = 0, minus = 0, strength = 0;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const tr = Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));
    const up = b.high - p.high, down = p.low - b.low;
    const dmUp = up > down && up > 0 ? up : 0, dmDown = down > up && down > 0 ? down : 0;
    if (i <= length) { range += tr; plus += dmUp; minus += dmDown; if (i < length) continue; }
    else { range += tr - range / length; plus += dmUp - plus / length; minus += dmDown - minus / length; }
    const diUp = range ? (100 * plus) / range : 0, diDown = range ? (100 * minus) / range : 0;
    out[i] = { plus: diUp, minus: diDown };
    const dx = diUp + diDown ? (100 * Math.abs(diUp - diDown)) / (diUp + diDown) : 0;
    const n = i - length + 1;                                   // how many DX values have been seen
    if (n <= length) { strength += dx / length; if (n === length) out[i].adx = strength; }
    else { strength = (strength * (length - 1) + dx) / length; out[i].adx = strength; }
  }
  return out;
}

/** Heikin Ashi candles. These are averages, not traded prices, and are for drawing only. */
export function heikinAshi<T extends { open: number; high: number; low: number; close: number }>(bars: T[]): T[] {
  const out: T[] = [];
  for (const b of bars) {
    const prev = out.at(-1);
    const open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    const close = (b.open + b.high + b.low + b.close) / 4;
    out.push({ ...b, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) });
  }
  return out;
}
