// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PassCurve } from "../PropCompare";

vi.mock("@/app/actions", () => ({ compareProp: vi.fn() }));
afterEach(cleanup);

const group = {
  name: "Example", horizon: 3,
  rows: ["Alpha", "Beta"].map((name, i) => ({
    name, units: 1, active: 30, probability: .5, low: .48, high: .52,
    breach: .2, median: 3, curve: [0, i ? .1 : .2, .5],
  })),
};

it("explains why a deadline rules out every strategy", () => {
  render(<PassCurve group={group} minDays={4} lookup={id => id} />);
  expect(screen.getByText(/at least 4 qualifying days/)).toBeTruthy();
  expect(screen.queryByRole("img")).toBeNull();
});

it("lets the researcher inspect the same day for each strategy", () => {
  render(<PassCurve group={group} minDays={2} lookup={id => id} />);
  fireEvent.change(screen.getByRole("slider"), { target: { value: 1 } });
  expect(screen.getByText("Day 2 · 20.00%")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Strategy to inspect"), { target: { value: "Beta" } });
  expect(screen.getByText("Day 2 · 10.00%")).toBeTruthy();
  expect(screen.getByRole("img", { name: /Beta/ })).toBeTruthy();
});
