import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Vercel's Hobby plan takes at most 12 server functions per deployment, and every different time limit
 * makes another one. The site is at the limit: a new value here built fine and then failed to deploy
 * (PR 125). Use one of the values below, or join functions before adding one.
 */
const APP = path.join(__dirname, "../../app");
const PAGE_LIMITS = new Set(["300"]);
const ROUTE_LIMITS = new Set(["default", "20", "60", "90", "120", "130", "200", "300"]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /^(page|layout|route)\.tsx?$/.test(name) ? [p] : [];
  });
}

describe("server functions stay within the hosting plan", () => {
  const limits = files(APP).map((f) => ({
    file: path.relative(APP, f),
    limit: readFileSync(f, "utf8").match(/export const maxDuration = (\d+)/)?.[1] ?? "default",
  }));

  it("pages share one time limit", () => {
    const odd = limits.filter((x) => !x.file.endsWith("route.ts") && x.limit !== "default" && !PAGE_LIMITS.has(x.limit));
    expect(odd).toEqual([]);
  });

  it("routes add no new time limit", () => {
    expect(limits.filter((x) => x.file.endsWith("route.ts") && !ROUTE_LIMITS.has(x.limit))).toEqual([]);
  });
});
