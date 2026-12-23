// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const act = vi.hoisted(() => ({ deleteStrategy: vi.fn(), setRunDeleted: vi.fn() }));
vi.mock("@/app/actions", () => ({ deleteStrategy: act.deleteStrategy }));
vi.mock("@/app/runActions", () => ({ setRunDeleted: act.setRunDeleted }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));

import { RowActions } from "../RowActions";

let answer: (r: { ok: boolean; error?: string }) => void;
const later = () => new Promise<{ ok: boolean; error?: string }>((ok) => { answer = ok; });
beforeEach(() => { act.deleteStrategy.mockImplementation(later); act.setRunDeleted.mockImplementation(later); });
afterEach(cleanup);

const row = () => render(<table><tbody><tr><td><RowActions kind="strategy" id="s1" name="Gap fade" /></td></tr></tbody></table>);
const remove = () => {
  fireEvent.click(screen.getByRole("button", { name: "Delete Gap fade" }));
  fireEvent.click(screen.getByRole("button", { name: "Yes, delete Gap fade" }));
};

describe("deleting a row", () => {
  it("marks the row gone before the server answers", () => {
    const { container } = row();
    fireEvent.click(screen.getByRole("button", { name: "Delete Gap fade" }));
    expect(container.querySelector("[data-gone]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete Gap fade" }));
    expect(container.querySelector("tr [data-gone]")).not.toBeNull();
    expect(act.deleteStrategy).toHaveBeenCalledWith("s1");
  });

  it("brings the row back with the reason when the server says no", async () => {
    const { container } = row();
    remove();
    answer({ ok: false, error: "Strategy not found" });
    expect((await screen.findByRole("alert")).textContent).toBe("Strategy not found");
    expect(container.querySelector("[data-gone]")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete Gap fade" })).toBeTruthy();
  });

  it("puts a deleted run back at once", () => {
    const { container } = render(<RowActions kind="run" id="r1" name="ORB" deleted />);
    fireEvent.click(screen.getByRole("button", { name: "Put back ORB" }));
    expect(container.querySelector("[data-gone]")).not.toBeNull();
    expect(act.setRunDeleted).toHaveBeenCalledWith("r1", false);
  });
});
