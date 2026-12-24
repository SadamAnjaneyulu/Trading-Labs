// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Card } from "@/lib/card";
import { TestCard } from "../TestCard";

afterEach(cleanup);
const card: Card = { kind: "card", id: "c", tool: "test_idea", args: { symbol: "NIFTY" }, words: "", notTested: [], problems: [], edited: [], pasted: "", changes: [],
  rows: [{ label: "Exit", value: "Stop 50 points", from: "your words" }],
  fields: [{ key: "params.stop_value", label: "Stop size", value: "50", kind: "number" }] } as unknown as Card;
const open = () => fireEvent.click(screen.getByRole("button", { name: "Change exit" }));
const type = (value: string) => { const box = screen.getByLabelText("Stop size"); fireEvent.change(box, { target: { value } }); fireEvent.blur(box); };
const settle = () => act(async () => { await new Promise((r) => setTimeout(r)); });

it("saves a changed setting, and not one left as it was", async () => {
  const save = vi.fn(async () => card);
  render(<TestCard card={card} busy={false} onRun={vi.fn()} onSave={save} />);
  open();
  type("50");
  expect(save).not.toHaveBeenCalled();
  type("40");
  await settle();
  expect(save).toHaveBeenCalledExactlyOnceWith({ "params.stop_value": "40" });
});

it("saves the last change before it runs", async () => {
  const order: string[] = [];
  render(<TestCard card={card} busy={false} onRun={() => order.push("run")} onSave={async () => { await Promise.resolve(); order.push("saved"); return card; }} />);
  open();
  type("40");
  fireEvent.click(screen.getByRole("button", { name: /Saving|Run/ }));
  await settle();
  expect(order).toEqual(["saved", "run"]);
});

it("does not run after a refused change, says why, and shows the saved value again", async () => {
  const run = vi.fn();
  render(<TestCard card={card} busy={false} onRun={run} onSave={async () => "This chat is still working."} />);
  open();
  type("40");
  fireEvent.click(screen.getByRole("button", { name: /Saving|Run/ }));
  await settle();
  expect(run).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("still working");
  expect((screen.getByLabelText("Stop size") as HTMLInputElement).value).toBe("50");
});

it("cannot run with a blank, and offers the fix in one tap", async () => {
  const save = vi.fn(async () => card);
  render(<TestCard card={{ ...card, problems: [{ field: "params.stop_value", text: "The stop needs a size.", fix: { label: "Use 50", edits: { "params.stop_value": "50" } } }] }} busy={false} onRun={vi.fn()} onSave={save} />);
  expect((screen.getByRole("button", { name: "Run this test" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Use 50" }));
  await settle();
  expect(save).toHaveBeenCalledWith({ "params.stop_value": "50" });
});
