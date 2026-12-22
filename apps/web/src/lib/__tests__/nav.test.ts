import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { locate, SECTIONS } from "@/lib/nav";

const at = (path: string) => {
  const here = locate(path);
  return here && `${here.section.label} / ${here.tab.label}`;
};

it("has the six menu items in order", () => {
  expect(SECTIONS.map((s) => s.label)).toEqual(["Desk", "Test", "Brokers", "Runs", "Prop", "Data"]);
});

it("puts each address in one section", () => {
  expect(at("/app")).toBe("Desk / Overview");
  expect(at("/app/strategies/abc")).toBe("Desk / Strategies");
  expect(at("/app/strategies/abc/paper")).toBe("Desk / Strategies");
  expect(at("/app/strategies/new")).toBe("Test / New idea");
  expect(at("/app/runs/abc")).toBe("Runs / Runs");
  expect(at("/app/gates")).toBe("Settings / Gates");
  expect(at("/app/labrador")).toBeNull();
});

it("keeps every page of the app reachable from a menu item or its tabs", () => {
  const root = fileURLToPath(new URL("../../app/app", import.meta.url));
  const pages = (dir: string, path: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? pages(join(dir, e.name), `${path}/${e.name}`) : e.name === "page.tsx" ? [path] : []);
  const all = pages(root, "/app");
  expect(all.length).toBeGreaterThan(15);
  for (const p of all) expect(at(p.replace(/\[\w+\]/g, "x")), p).not.toBeNull();
});
