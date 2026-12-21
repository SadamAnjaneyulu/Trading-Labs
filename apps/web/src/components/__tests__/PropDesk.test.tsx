// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PropDesk } from "../PropDesk";
import { sizePortfolio } from "@/app/actions";

vi.mock("@/app/actions", () => ({ sizePortfolio: vi.fn(), monitorStrategy: vi.fn() }));
vi.mock("../Output", () => ({ useOutput: () => ({ log: () => {} }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
afterEach(cleanup);

const sources = ["Indian equity", "US futures prop"].map((market, i) => ({
  id: String(i), name: "Strategy " + i, stage: "paper", instrument: "", market, daysPerYear: 252, forwardSnapshot: null,
}));

it("transfers a sized INR basket to Prop sim and invalidates it on edits", async () => {
  vi.mocked(sizePortfolio).mockResolvedValue({ ok: true, data: {
    start: "2024-01-01", end: "2024-05-31", days: 100, volatility: 200, worst: 300,
    rows: [{ share: 1, volatility: 100, used: 200, units: 2 }], correlation: [[1]],
  } });
  render(<PropDesk sources={sources} ruleSets={[]} />);
  fireEvent.click(screen.getByText("Portfolio sizing"));
  fireEvent.change(screen.getByLabelText(/Add strategy/), { target: { value: "0" } });
  expect(screen.getByRole("option", { name: /Strategy 1/ }).hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText(/Daily volatility budget/), { target: { value: "200" } });
  fireEvent.change(screen.getByLabelText(/First simulation day/), { target: { value: "2024-06-01" } });
  fireEvent.click(screen.getByText("Calculate sizes"));
  fireEvent.click(await screen.findByText("Load sizes into Prop sim"));
  expect((screen.getByLabelText("Contracts") as HTMLInputElement).value).toBe("2");
  expect((screen.getByLabelText(/Use days from/) as HTMLInputElement).value).toBe("2024-06-01");
  expect(screen.getByLabelText("Account size (INR)")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Weight for Strategy 0"), { target: { value: "2" } });
  expect(screen.queryByLabelText("Contracts")).toBeNull();
  expect(screen.queryByText("Load sizes into Prop sim")).toBeNull();
});
