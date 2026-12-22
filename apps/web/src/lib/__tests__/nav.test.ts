import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { findPages, locate, SECTIONS } from "@/lib/nav";

const at = (path: string) => {
  const here = locate(path);
  return here && `${here.section.label} / ${here.tab.label}`;
};

it("has the six menu items in order", () => {
  expect(SECTIONS.map((s) => s.label)).toEqual(["Desk", "Markets", "Research", "Strategies", "Portfolio", "Data"]);
});

it("puts each address in one section", () => {
  expect(at("/app")).toBe("Desk / Overview");
  expect(at("/app/strategies/abc")).toBe("Strategies / All strategies");
  expect(at("/app/strategies/abc/paper")).toBe("Strategies / All strategies");
  expect(at("/app/strategies/new")).toBe("Research / New test");
  expect(at("/app/runs/abc")).toBe("Research / Runs");
  expect(at("/app/gates")).toBe("Settings / Gates");
  expect(at("/app/markets")).toBe("Markets / Day view");
  expect(at("/app/markets/forecast")).toBe("Markets / GARCH and Monte Carlo");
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

it("finds a page by its name or by another word for it", () => {
  const find = (text: string, admin = false) => findPages(text, admin).map((p) => p.label);
  expect(find("monte carlo")).toEqual(["GARCH and Monte Carlo"]);
  expect(find("greeks")).toEqual(["Option chain"]);
  expect(find("smile")).toEqual(["Volatility surface"]);
  expect(find("groww live")).toEqual([]);
  expect(find("groww live", true)).toEqual(["Groww live"]);
});
