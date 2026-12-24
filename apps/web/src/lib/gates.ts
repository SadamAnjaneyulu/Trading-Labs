import { GATES, type GateThresholds, type Validation } from "./constants";

export type GateVerdict = {
  kind: "none" | "fail" | "partial" | "pass";
  failed: number;
  untested: number;
  text: string;
};

/**
 * A strategy passes only when every gate the user has set has a value that clears it.
 * Gates without a threshold are off. Missing evidence counts as untested, never as a pass.
 */
export function evaluateGates(v: Validation, thresholds: GateThresholds): GateVerdict {
  const res: ("p" | "f" | "t")[] = [];
  for (const g of GATES) {
    const th = thresholds[g.key];
    if (th == null) continue;
    const x = v[g.field];
    if (x == null) {
      res.push("t");
      continue;
    }
    res.push((g.dir === "min" ? x >= th : x <= th) ? "p" : "f");
  }
  res.push(v.cost === "fail" ? "f" : v.cost === "pass" ? "p" : "t");
  if (v.cross === "fail") res.push("f");
  else if (v.cross === "pass") res.push("p");
  res.push(v.oos === "contaminated" || v.oos === "fail" ? "f" : v.oos === "untouched" ? "p" : "t");

  const failed = res.filter((r) => r === "f").length;
  const untested = res.filter((r) => r === "t").length;
  if (failed) return { kind: "fail", failed, untested, text: `Fails ${failed}` };
  if (untested === res.length) return { kind: "none", failed, untested, text: "Not tested" };
  if (untested) return { kind: "partial", failed, untested, text: `${untested} untested` };
  return { kind: "pass", failed, untested, text: "Passes set gates" };
}
