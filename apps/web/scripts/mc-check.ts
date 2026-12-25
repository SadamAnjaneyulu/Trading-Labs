/** Runs the live simulation on the asks that services/engine/engine/mc_check.py prepared. Usage: jiti scripts/mc-check.ts DIR */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCheck, type CheckInput } from "../src/lib/live/mcCheck";

const dir = process.argv[2];
for (const symbol of ["NIFTY", "BANKNIFTY", "SENSEX"]) {
  const input = JSON.parse(readFileSync(join(dir, `${symbol}.json`), "utf8")) as CheckInput;
  const started = Date.now(), out = runCheck(input);
  writeFileSync(join(dir, `${symbol}.sim.json`), JSON.stringify(out));
  console.log("SIMULATED", symbol, out.length, "asks", out.filter((a) => "skip" in a).length, "skipped", `${Math.round((Date.now() - started) / 1000)}s`);
}
