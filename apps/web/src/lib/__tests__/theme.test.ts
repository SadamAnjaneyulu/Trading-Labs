// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { readTheme, saveTheme, THEME_SCRIPT } from "@/lib/theme";

let dark = false;
const media = { get matches() { return dark; }, addEventListener: (_: string, f: () => void) => { changed = f; } };
let changed = () => {};

beforeEach(() => { localStorage.clear(); dark = false; vi.stubGlobal("matchMedia", () => media); });
const run = () => new Function(THEME_SCRIPT)();
const now = () => document.documentElement.dataset.theme;

it("opens light until someone picks, even on a dark computer", () => {
  dark = true;
  run();
  expect(now()).toBe("light");
  expect(readTheme()).toBe("light");
});

it("applies a pick at once and keeps it for the next page", () => {
  run();
  saveTheme("dark");
  expect(now()).toBe("dark");
  expect(readTheme()).toBe("dark");
  document.documentElement.dataset.theme = "light";
  run();
  expect(now()).toBe("dark");
});

it("follows the computer only when asked to", () => {
  run();
  saveTheme("system");
  expect(now()).toBe("light");
  dark = true;
  changed();
  expect(now()).toBe("dark");
});
