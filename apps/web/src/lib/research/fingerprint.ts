/**
 * Fingerprints and result comparison for reproducible research runs. Pure: no server dependencies,
 * so it is unit tested directly.
 *
 * Every ledger entry stores what produced it (web and engine commits, a hash of the exact bars, a hash
 * of the code for AI written runs, the full request) and a hash of the result. A rerun recomputes the
 * result and compares hashes, so a match proves the numbers reproduce without printing any of them.
 */
import { createHash } from "node:crypto";

export type DataFingerprint = { sha256: string; rows: number; first: string | null; last: string | null };
export type EngineFingerprint = { engine: string; data: DataFingerprint };
export type RunFingerprint = {
  web_commit: string;
  engine_commit: string | null;
  data: DataFingerprint | null;
  code_sha256: string | null;
  request_sha256: string;
  result_sha256: string;
};

export const WEB_COMMIT = (process.env.VERCEL_GIT_COMMIT_SHA || "local").slice(0, 40);

export const sha256Hex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** JSON with object keys sorted at every level, so equal values always give equal text. */
export function stableStringify(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(",")}}`;
}

/** The result without its own fingerprint, which describes the inputs rather than the numbers. */
export function resultHash(result: unknown): string {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const { fingerprint: _f, ...rest } = result as Record<string, unknown>;
    return sha256Hex(stableStringify(rest));
  }
  return sha256Hex(stableStringify(result));
}

export function makeFingerprint(o: { engine?: EngineFingerprint | null; code?: string | null; request: unknown; result: unknown }): RunFingerprint {
  return {
    web_commit: WEB_COMMIT,
    engine_commit: o.engine?.engine ?? null,
    data: o.engine?.data ?? null,
    code_sha256: o.code ? sha256Hex(o.code) : null,
    request_sha256: sha256Hex(stableStringify(o.request)),
    result_sha256: resultHash(o.result),
  };
}

/**
 * Paths where two results differ, numbers compared with a relative tolerance. Returns at most `max`
 * paths plus the total count. commonKeysOnly skips keys that one side lacks (a stored copy may have
 * been slimmed to fit the size limit). Paths only, never values, so a rerun can say where an out of sample
 * number moved without showing it.
 */
export function diffPaths(a: unknown, b: unknown, opts: { max?: number; tol?: number; commonKeysOnly?: boolean } = {}): { count: number; paths: string[] } {
  const { max = 10, tol = 1e-9, commonKeysOnly = false } = opts;
  const paths: string[] = [];
  let count = 0;
  const add = (p: string) => {
    count++;
    if (paths.length < max) paths.push(p || "(root)");
  };
  const walk = (x: unknown, y: unknown, p: string) => {
    if (typeof x === "number" && typeof y === "number") {
      if (Number.isNaN(x) && Number.isNaN(y)) return;
      if (Math.abs(x - y) > tol * Math.max(1, Math.abs(x), Math.abs(y))) add(p);
      return;
    }
    if (x === null || y === null || typeof x !== "object" || typeof y !== "object") {
      if (x !== y) add(p);
      return;
    }
    if (Array.isArray(x) !== Array.isArray(y)) return add(p);
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) add(`${p}.length`);
      for (let i = 0; i < Math.min(x.length, y.length); i++) walk(x[i], y[i], `${p}[${i}]`);
      return;
    }
    const xo = x as Record<string, unknown>;
    const yo = y as Record<string, unknown>;
    for (const k of new Set([...Object.keys(xo), ...Object.keys(yo)])) {
      if (k === "fingerprint") continue;
      if (commonKeysOnly && (!(k in xo) || !(k in yo))) continue;
      walk(xo[k], yo[k], p ? `${p}.${k}` : k);
    }
  };
  walk(a, b, "");
  return { count, paths };
}
