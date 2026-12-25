/**
 * The live readings' own functions on the asks that services/engine/engine/model_check.py prepared.
 * Usage: jiti scripts/model-check.ts DIR. Writes SYMBOL.live.answers.json and NIFTY.options.answers.json.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pastPaths, spread, usualAhead, type GarchFit } from "../src/lib/live/paths";
import { dayMove, endAbove, touchChance } from "../src/lib/live/read";

const dir = process.argv[2];
const AHEAD = [1, 5, 10, 20], SHARES = [0.05, 0.25, 0.75, 0.95], PATHS = 2000, SEED = 7;

type Live = { closes: number[]; usual: { fit: GarchFit; today: number }[]; paths: { from: number; to: number }[] };
for (const symbol of ["NIFTY", "BANKNIFTY", "SENSEX"]) {
  const input = JSON.parse(readFileSync(join(dir, `${symbol}.live.json`), "utf8")) as Live;
  const started = Date.now();
  const usual = input.usual.map((u) => usualAhead(u.fit, u.today, 1)[0]);
  const paths = input.paths.map((p) => {
    const drawn = pastPaths(input.closes.slice(p.from, p.to), Math.max(...AHEAD), PATHS, SEED);
    return AHEAD.map((k) => spread(drawn, k - 1, SHARES));
  });
  writeFileSync(join(dir, `${symbol}.live.answers.json`), JSON.stringify({ usual, paths }));
  console.log("LIVE", symbol, usual.length, "usual", paths.length, "paths", `${Math.round((Date.now() - started) / 1000)}s`);
}

type Ask = { spot: number; forward: number; iv: number; T: number; days_left: number; garch_vol: number };
const file = join(dir, "NIFTY.options.json");
if (existsSync(file)) {
  const input = JSON.parse(readFileSync(file, "utf8")) as { asks: Ask[]; levels: number[]; step: number };
  const round = (v: number) => (input.step > 0 ? Math.round(v / input.step) * input.step : v);
  const odds = input.asks.map((a) => {
    const from = a.spot;
    const one = (vol: number) => {
      const daySigma = dayMove(vol, a.T, a.days_left, 252), expirySigma = vol * Math.sqrt(a.T);
      const span = (sigma: number, end: number, levels: number[]) => ({
        levels,
        touch: levels.map((v) => touchChance(from, v, sigma, end)),
        finish: levels.map((v) => (v >= from ? endAbove(end, v, sigma) : 1 - endAbove(end, v, sigma))),
      });
      return { daySigma, expirySigma, span };
    };
    const iv = one(a.iv), garch = one(a.garch_vol);
    // The levels are the panel's, from option prices; GARCH is scored at the same levels.
    const dayLevels = input.levels.map((k) => round(from * Math.exp(k * iv.daySigma)));
    const expLevels = input.levels.map((k) => round(from * Math.exp(k * iv.expirySigma)));
    return {
      iv: { sigma: iv.daySigma, day: iv.span(iv.daySigma, from, dayLevels), expiry: iv.span(iv.expirySigma, a.forward, expLevels) },
      garch: { sigma: garch.daySigma, day: garch.span(garch.daySigma, from, dayLevels), expiry: garch.span(garch.expirySigma, a.forward, expLevels) },
    };
  });
  writeFileSync(join(dir, "NIFTY.options.answers.json"), JSON.stringify({ odds }));
  console.log("OPTIONS", odds.length, "asks");
}
