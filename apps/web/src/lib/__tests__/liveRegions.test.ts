import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "../../..");
const config = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as {
  functions: Record<string, { regions?: string[] }>;
};

describe("routes that run in Mumbai", () => {
  // Deribit does not serve US addresses, and ICICI's routes are kept beside it in India.
  for (const route of ["deribit", "futures", "bars"]) {
    const path = `src/app/api/live/${route}/route.ts`;
    it(`runs ${route} in Mumbai`, () => {
      expect(existsSync(join(root, path))).toBe(true);
      expect(config.functions[path]?.regions).toEqual(["bom1"]);
    });
  }
});
