// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ValidateClient } from "../ValidateClient";

const h = vi.hoisted(() => ({ runPbo: vi.fn(), saveRobustness: vi.fn() }));
vi.mock("@/app/actions", () => ({ runPbo: h.runPbo, saveRobustness: h.saveRobustness, runCostStress: vi.fn(), runRealityCheck: vi.fn(), runWalkForward: vi.fn() }));
vi.mock("../Output", () => ({ useOutput: () => ({ log: vi.fn() }) }));

afterEach(cleanup);

it("saves the check with the settings that produced the number on screen", async () => {
  h.runPbo.mockResolvedValue({ ok: true, data: { pbo: 0.4, n_splits: 2, n_strategies: 2, median_oos_rank: 0.5, prob_oos_loss: 0.5 } });
  h.saveRobustness.mockResolvedValue({ ok: true, data: { name: "A", value: 0.4 } });
  render(<ValidateClient strategies={[]} all={[{ id: "s1", name: "A" }]} />);
  fireEvent.change(screen.getByRole("textbox", { name: /One row per period/ }), { target: { value: "1,2" } });
  fireEvent.click(screen.getByRole("button", { name: "Compute PBO" }));
  await screen.findByLabelText("Record this PBO on");
  fireEvent.change(screen.getByLabelText("Blocks (even)"), { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText("Record this PBO on"), { target: { value: "s1" } });
  fireEvent.click(screen.getByRole("button", { name: "Save to strategy" }));
  await waitFor(() => expect(h.saveRobustness).toHaveBeenCalledWith({ strategyId: "s1", test: "pbo", csv: "1,2", n_blocks: 16 }));
});
