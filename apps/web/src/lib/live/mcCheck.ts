/**
 * The live simulation to the close, run on stored days for services/engine/engine/mc_check.py. It calls the panel's own
 * functions, so what is checked is what the Markets page draws. Pure: the files are read by scripts/mc-check.ts.
 */
import { ahead, buildModel, GRID, race, simulate, toSessions, type Paths, type PriceBar } from "./intraday";
import { spread } from "./paths";

export type CheckSession = { day: string; bars: [number, number, number][] };
/** touch: [steps ahead, log level, 0 up or 1 down]. race: [up level, down level, 0 if the target is up, 1 if down]. */
export type CheckAsk = { t: number; m: number; var: number; touch: [number, number, number][]; race: [number, number, number][] };
export type CheckInput = { step: number; past_sessions: number; sessions: CheckSession[]; asks: CheckAsk[] };
export type CheckAnswer = { touch: number[]; race: number[]; bands: number[]; total: number; days: number } | { skip: string };

const PATHS = 2000, SEED = 7;
const toBars = (s: CheckSession): PriceBar[] => s.bars.map(([at, open, close]) => ({ at, open, close }));
const cut = (p: Paths, n: number): Paths => ({ moves: p.moves.map((m) => m.slice(0, n)), scales: p.scales });

export function runCheck(input: CheckInput): CheckAnswer[] {
  if (input.step !== GRID.india.step) throw new Error(`Only the tested ${GRID.india.step} minute step is checked.`);
  const models = new Map<number, ReturnType<typeof buildModel>>();
  return input.asks.map((ask) => {
    if (!models.has(ask.t)) {
      const past = input.sessions.slice(Math.max(0, ask.t - input.past_sessions), ask.t).flatMap(toBars);
      models.set(ask.t, buildModel(toSessions(past, "india"), "india"));
    }
    const model = models.get(ask.t);
    if (!model) return { skip: "fewer than 10 full past sessions" };
    if (!(ask.var > 0)) return { skip: "no GARCH variance" };
    const done = ask.m / input.step;
    const today = toSessions(toBars(input.sessions[ask.t]).slice(0, done), "india")[0];
    const { vars } = ahead(model, ask.var * model.inside, today?.moves ?? [], done, 0);
    const paths = simulate(model, vars, PATHS, SEED);
    const touch = ask.touch.map(([n, lvl, side]) =>
      side === 0 ? race(cut(paths, n), vars.slice(0, n), lvl, -Infinity, "down", SEED).up
        : race(cut(paths, n), vars.slice(0, n), Infinity, -lvl, "up", SEED).down);
    const races = ask.race.map(([up, down, target]) => {
      const r = race(paths, vars, up, down, target === 0 ? "down" : "up", SEED);
      return target === 0 ? r.up : r.down;
    });
    return { touch, race: races, bands: spread(paths.moves, vars.length - 1, [0.05, 0.25, 0.75, 0.95]),
      total: vars.reduce((s, v) => s + v, 0), days: model.days };
  });
}
