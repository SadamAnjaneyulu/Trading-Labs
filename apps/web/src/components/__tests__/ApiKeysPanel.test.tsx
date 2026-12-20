// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@/app/actions", () => ({
  listApiKeys: async () => ({ ok: true, data: [{ id: "k1", name: "Old laptop", prefix: "tl_abcdefg", createdAt: "2026-12-01T10:00:00Z", lastUsedAt: null }] }),
  createApiKey: async (name: string) => ({ ok: true, data: { id: "k2", name, prefix: "tl_newkey0", createdAt: "2026-12-20T10:00:00Z", key: "tl_newkey0000000000000000000000000" } }),
  revokeApiKey: async (id: string) => ({ ok: true, data: { id } }),
}));
vi.mock("../Output", () => ({ useOutput: () => ({ log: () => {} }) }));
import { ApiKeysPanel } from "../ApiKeysPanel";

describe("API keys panel", () => {
  it("shows a new key once, fills it into the connect commands, and revokes with a second click", async () => {
    render(<ApiKeysPanel />);
    await waitFor(() => expect(screen.getByText("Old laptop")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Key name"), { target: { value: "Desk laptop" } });
    fireEvent.click(screen.getByRole("button", { name: "Make a key" }));
    await waitFor(() => expect(screen.getByText(/shown once/)).toBeTruthy());
    expect(screen.getByText((t) => t.includes("claude mcp add --transport http trading-labs") && t.includes("tl_newkey0000000000000000000000000"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "I saved it" }));
    expect(screen.queryByText("tl_newkey0000000000000000000000000")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Revoke" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Revoke for good" }));
    await waitFor(() => expect(screen.queryByText("Desk laptop")).toBeNull());
  });
});
