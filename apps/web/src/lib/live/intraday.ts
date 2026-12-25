/** Monte Carlo of the rest of one session, from past sessions' bars. GARCH gives the day's size. Pure. */

export type Venue = "india" | "crypto";
export type PriceBar = { at: number; open: number; close: number };

/** India trades 09:15 to 15:30 IST in 5 minute steps. Crypto never shuts, so its day is the UTC day in 30 minute steps. */
export const GRID = {
  india: { step: 5, slots: 75, start: 9 * 60 + 15, offset: 330, full: 70, block: 6, keep: 40 },
  crypto: { step: 30, slots: 48, start: 0, offset: 0, full: 47, block: 2, keep: 19 },
} as const;

const MINUTE = 60_000, MIN_SESSIONS = 10;

export type Grid = { step: number; slots: number; start: number; offset: number; full: number; block: number; keep: number };

/** The bar sizes, in minutes, the simulation can be rebuilt on. The first tested size is GRID's own step. */
export const STEPS = { india: [1, 5, 15, 30, 60], crypto: [5, 15, 30, 60, 240] } as const;

/**
 * The grid for a bar size. Other sizes keep the tested grid's settings in clock time, not in bars: a session may
 * still miss the same minutes, the paths still draw past days in blocks of the same length, and the same number of
 * past days is kept. Only GRID's own step has been studied; the others are untested.
 */
export function grid(venue: Venue, step: number = GRID[venue].step): Grid {
  const base = GRID[venue];
  if (step === base.step) return base;
  const length = base.step * base.slots, missing = (base.slots - base.full) * base.step, together = base.block * base.step;
  const slots = Math.ceil(length / step);
  return { ...base, step, slots, full: Math.max(1, slots - Math.max(1, Math.floor(missing / step))), block: Math.max(1, Math.round(together / step)) };
}

export function place(at: number, venue: Venue, g: Grid = GRID[venue]) {
  const { offset, start, step, slots } = g;
  const local = at / MINUTE + offset;
  const slot = Math.floor((local - Math.floor(local / 1440) * 1440 - start) / step);
  return { day: new Date(at + offset * MINUTE).toISOString().slice(0, 10), slot: slot >= 0 && slot < slots ? slot : null };
}

export type Session = { day: string; open: number; close: number; count: number; moves: number[]; closes: (number | null)[] };

/** Bars of any size up to one step, gathered into sessions. A move is from the step before, the first from the open. */
export function toSessions(bars: PriceBar[], venue: Venue, g: Grid = GRID[venue]): Session[] {
  const days = new Map<string, { open: number; closes: (number | null)[] }>();
  for (const bar of [...bars].sort((a, b) => a.at - b.at)) {
    const { day, slot } = place(bar.at, venue, g);
    if (slot == null) continue;
    let held = days.get(day);
    if (!held) days.set(day, held = { open: bar.open, closes: Array<number | null>(g.slots).fill(null) });
    held.closes[slot] = bar.close;                            // the newest bar in a step closes it
  }
  return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, { open, closes }]) => {
    let last = open, count = 0;
    const moves = closes.map((c) => {
      if (c == null) return 0;
      const move = Math.log(c / last);
      last = c;
      count++;
      return move;
    });
    return { day, open, close: last, count, moves, closes };
  });
}

export type Model = {
  /** Share of a session's movement that falls in each step. Sums to 1. */
  weights: number[];
  /** Past sessions' moves in units of the usual size of that step on that day. */
  shocks: number[][];
  /** How big each past day was against the average one. */
  scales: number[];
  /** Share of a close to close day that happens inside the session, the rest being the overnight gap. */
  inside: number;
  days: number;
  /** Steps taken together from one past day. */
  block: number;
};

const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);

// India allows five missing steps, so a session that stops at 15:15 for the closing auction still counts.
export function buildModel(past: Session[], venue: Venue, g: Grid = GRID[venue]): Model | null {
  // The newest days only, so the set does not change while today's bars push old ones out of what was read.
  const full = past.filter((s) => s.count >= g.full && sum(s.moves.map((m) => m * m)) > 0).slice(-g.keep);
  if (full.length < MIN_SESSIONS) return null;
  const moved = full.map((s) => sum(s.moves.map((m) => m * m))), usual = sum(moved) / full.length;
  const raw = full[0].moves.map((_, k) => sum(full.map((s, d) => s.moves[k] ** 2 / moved[d])) / full.length);
  const weights = raw.map((w) => Math.max(w, 1e-6));
  const shocks = full.map((s, d) => s.moves.map((m, k) => m / Math.sqrt(moved[d] * weights[k])));
  // Take out the past drift: the paths say how far, not which way.
  weights.forEach((_, k) => {
    const mean = sum(shocks.map((z) => z[k])) / shocks.length;
    for (const z of shocks) z[k] -= mean;
  });
  let inside = 1;
  if (venue === "india") {
    // An overnight jump only between neighbouring sessions: a hole in the data (stored days that stop short of ICICI's) would
    // count weeks of movement as one night. India never shuts for more than 5 calendar days in a row.
    const gaps = past.slice(1).flatMap((s, i) => (Date.parse(s.day) - Date.parse(past[i].day) <= 5 * 86_400_000 ? [Math.log(s.open / past[i].close) ** 2] : []));
    const gap = gaps.length ? sum(gaps) / gaps.length : 0;
    inside = usual / (usual + gap);
  }
  return { weights, shocks, scales: moved.map((m) => Math.sqrt(m / usual)), inside, days: full.length, block: g.block };
}

/**
 * The variance still to come in each step, with `done` steps closed and `part` of the next one gone. `day` is the
 * usual variance of a whole session. Once the day is under way the rest is scaled by the average of 1 and how hot
 * today has run against usual (the "Half" rule of docs/UPDATE_STUDY.md).
 */
export function ahead(model: Model, day: number, moves: number[], done: number, part: number) {
  const usual = day * sum(model.weights.slice(0, done)), so = sum(moves.slice(0, done).map((m) => m * m));
  const heat = done > 0 && usual > 0 ? so / usual : 1;
  const vars = model.weights.slice(done).map((w) => (w * day * (1 + heat)) / 2);
  if (vars.length) vars[0] *= Math.max(0, 1 - part);
  return { vars, heat };
}

/** A small seeded generator, so the paths stay put while only the price moves. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Paths = { moves: number[][]; scales: number[] };

/** Log moves from the price now. A short stretch at a time comes from one past day, at the same time of day. */
export function simulate(model: Model, vars: number[], count: number, seed: number): Paths {
  const next = random(seed), days = model.shocks.length, first = model.weights.length - vars.length;
  const scales: number[] = [];
  const moves = Array.from({ length: count }, () => {
    const scale = model.scales[Math.floor(next() * days)];
    scales.push(scale);
    let at = 0, from = 0;
    return vars.map((v, i) => {
      if (i % model.block === 0) from = Math.floor(next() * days);
      at += model.shocks[from][first + i] * Math.sqrt(v) * scale;
      return at;
    });
  });
  return { moves, scales };
}

/**
 * Which of two levels each path reaches first. `up` and `down` are log moves from the start. A touch inside a step is
 * allowed for (Brownian bridge). When both are touched in one step it counts as the stop.
 */
export function race(paths: Paths, vars: number[], up: number, down: number, stop: "up" | "down", seed: number) {
  // Its own stream: with the one that drew the paths, the touch draws would follow the paths' own draws.
  const next = random(seed ^ 0x5bd1e995);
  let tops = 0, bottoms = 0;
  paths.moves.forEach((path, p) => {
    let from = 0;
    for (let i = 0; i < path.length; i++) {
      const to = path[i], v = vars[i] * paths.scales[p] ** 2, a = next(), b = next();
      const top = to >= up || (v > 0 && a < Math.exp((-2 * (up - from) * (up - to)) / v));
      const bottom = to <= down || (v > 0 && b < Math.exp((-2 * (from - down) * (to - down)) / v));
      if (top || bottom) {
        if (top && (!bottom || stop === "up")) tops++;
        else bottoms++;
        return;
      }
      from = to;
    }
  });
  const n = paths.moves.length || 1;
  return { up: tops / n, down: bottoms / n, neither: 1 - (tops + bottoms) / n };
}
