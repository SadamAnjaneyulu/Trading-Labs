// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { NseCoverage } from "../NseCoverage";

afterEach(cleanup);
const none = { days: 0, first: null, last: null, bad: 0 };

describe("NseCoverage", () => {
  it("shows days and dates for each file", () => {
    render(<NseCoverage error={null} data={{ as_of: "2026-12-24T09:30:00+00:00", datasets: {
      fo: { days: 1200, first: "2022-01-03", last: "2026-12-23", bad: 0 }, participant_oi: none, participant_vol: none, equity: none } }} />);
    expect(screen.getByRole("row", { name: /every strike 1,200 2022-01-03 2026-12-23 0/ })).toBeTruthy();
    expect(screen.getByRole("row", { name: /open positions 0 none none 0/ })).toBeTruthy();
  });

  it("says when nothing is stored, or why it could not be read", () => {
    render(<NseCoverage error={null} data={{ as_of: "2026-12-24T09:30:00+00:00", datasets: { fo: none } }} />);
    expect(screen.getByText("No NSE files stored yet.")).toBeTruthy();
    cleanup();
    render(<NseCoverage error="engine is away" data={null} />);
    expect(screen.getByRole("alert").textContent).toBe("engine is away");
  });
});
