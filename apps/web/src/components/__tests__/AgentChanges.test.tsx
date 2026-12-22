// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
const save = vi.hoisted(() => vi.fn(async () => ({ ok: true, data: { id: "s1" } })));
vi.mock("@/app/runActions", () => ({ runAllChecks: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh, replace: vi.fn() }), usePathname: () => "/app/strategies/s1" }));
vi.mock("@/app/actions", () => ({ saveStrategy: save, deleteStrategy: vi.fn() }));
vi.mock("../Output", () => ({ useOutput: () => ({ log: vi.fn() }) }));

import { STRATEGY_CHANGED } from "../AgentChat";
import { StrategyForm } from "../StrategyForm";
import { StoredRows } from "../ResearchResults";

afterEach(cleanup);
const init = { id: "s1", name: "Old name", market: "Crypto" as const, stage: "idea" as const, backtest: {}, forward: {}, validation: {} };
const changed = () => act(() => { window.dispatchEvent(new CustomEvent(STRATEGY_CHANGED, { detail: "s1" })); });

it("takes the agent's change into a clean form", () => {
  const view = render(<StrategyForm init={init} />);
  changed();
  expect(refresh).toHaveBeenCalled();
  view.rerender(<StrategyForm init={{ ...init, name: "New name" }} />);
  expect(screen.getByDisplayValue("New name")).toBeTruthy();
});

it("will not save an edited form over the agent's change", async () => {
  render(<StrategyForm init={init} />);
  fireEvent.change(screen.getByDisplayValue("Old name"), { target: { value: "Mine" } });
  changed();
  await act(async () => { fireEvent.submit(document.querySelector("form")!); });
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText(/agent changed this strategy/)).toBeTruthy();
});

it("keeps what was typed while the agent's change was still loading", () => {
  const view = render(<StrategyForm init={init} />);
  changed();
  fireEvent.change(screen.getByDisplayValue("Old name"), { target: { value: "Mine" } });
  view.rerender(<StrategyForm init={{ ...init, name: "New name" }} />);
  expect(screen.getByDisplayValue("Mine")).toBeTruthy();
});

it("redraws the numbers with the agent's change", () => {
  const view = render(<StrategyForm init={{ ...init, backtest: { sharpe: 1 } }} />);
  changed();
  view.rerender(<StrategyForm init={{ ...init, backtest: { sharpe: 2 } }} />);
  expect(screen.getByText("2.00")).toBeTruthy();
});

it("shows stored rows with readable headings", () => {
  render(<StoredRows rows={[{ params: { fast: 5 }, in_sample: { total_trades: 12, sharpe: 1.234567 } }]} />);
  expect(screen.getByText("in sample: Total trades")).toBeTruthy();
  expect(screen.getByText("1.2346")).toBeTruthy();
});
