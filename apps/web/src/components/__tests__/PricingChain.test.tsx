// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChainTable } from "@/components/live/Panels";
import type { AnalyzedSlice } from "@/lib/live/types";

afterEach(cleanup);

const slice = { expiry: "2026-12-24", T: 1, forward: 100, forward_strikes: 1, atm_iv: 0.5, fitted: true, rows: [
  { strike: 90, iv: 0.4, otm: "P", call: { mid: 12, bid: 11, ask: 13, iv: 0.4, delta: 0.8 }, put: { mid: 1.234567, bid: 1.2, ask: 1.27, iv: 0.42, delta: -0.2 }, fair: { price: 1.2, iv: 0.4, mispricing: 0.034567, beyond_spread: false } },
] } as unknown as AnalyzedSlice;

it("defaults to OTM pricing, keeps strike selection, and offers the full chain", () => {
  const pick = vi.fn();
  render(<ChainTable slice={slice} strike={null} pick={pick} actionable />);
  expect(screen.getByText("OTM pricing view")).toBeTruthy();
  expect(screen.getByText("Within the quoted spread")).toBeTruthy();
  expect(screen.getByText("1.235")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "90" }));
  expect(pick).toHaveBeenCalledWith(90);
  fireEvent.click(screen.getByRole("button", { name: "Full chain" }));
  expect(screen.getByText("Calls")).toBeTruthy();
});

it("does not present a gap as actionable when trust is false", () => {
  render(<ChainTable slice={slice} strike={null} pick={() => {}} actionable={false} />);
  expect(screen.getByText("Curve read unavailable")).toBeTruthy();
});

it("marks a quote only when it is outside its spread and well past the usual miss", () => {
  const at = (strike: number, miss: number) => ({ strike, iv: 0.4, otm: "P", call: null, put: { mid: 1, bid: 0.9, ask: 1.1, iv: 0.4 },
    fair: { price: 1, iv: 0.4, mispricing: miss, half_spread: 0.1, beyond_spread: Math.abs(miss) > 0.1, iv_points: miss } });
  const rows = [at(90, 0.05), at(91, 0.05), at(92, 0.05), at(93, 0.12), at(94, 0.9)];
  render(<ChainTable slice={{ ...slice, forward_strikes: 3, rows } as unknown as AnalyzedSlice} strike={null} pick={() => {}} actionable />);
  expect(screen.getAllByText("Within the quoted spread")).toHaveLength(3);
  expect(screen.getByText("Near the curve")).toBeTruthy();
  expect(screen.getAllByText("Market above curve")).toHaveLength(1);
});
