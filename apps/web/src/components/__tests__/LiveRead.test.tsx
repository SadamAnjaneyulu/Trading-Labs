// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LiveOdds, MoveGauge, TomorrowSize } from "@/components/live/LiveRead";

afterEach(cleanup);

it("says how much of a usual day is used, in one sentence", () => {
  render(<MoveGauge symbol="NIFTY" now={24800} close={25000} closeDay="2026-12-23" priced={0.008} history={null} />);
  expect(screen.getByRole("heading").textContent).toBe("NIFTY is down 0.80% since the close of 23 Dec: 100% of a usual day is used.");
  expect(screen.getByText("Waiting for daily closes")).toBeTruthy();
});

it("gives the odds of a price typed in, for one day or to expiry", () => {
  render(<LiveOdds now={25000} forward={25020} daySigma={0.008} expirySigma={0.016} expiry="2026-12-30T15:30:00+05:30" step={50} />);
  const head = () => screen.getByRole("heading").textContent!;
  expect(head()).toContain("touching 25,200 within one day");
  fireEvent.change(screen.getByLabelText("Your price"), { target: { value: "24000" } });
  expect(head()).toContain("under 1% chance of touching 24,000");
  expect(head()).toContain("finishing below it");
  fireEvent.click(screen.getByRole("button", { name: "By expiry" }));
  expect(head()).toContain("before 30 Dec");
});

it("changes tomorrow's size with today's move", () => {
  const fit = { omega: 2e-6, alpha: 0.1, beta: 0.85, persistence: 0.95, mu: 0, next_var: 6.4e-5 };
  render(<TomorrowSize fit={fit} now={24000} close={25000} />);
  expect(screen.getByRole("heading").textContent).toMatch(/usual day tomorrow is ±1\.4\d%/);
});
