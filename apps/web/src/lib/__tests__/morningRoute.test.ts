import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.fn(), lock = vi.fn(), morning = vi.fn(async (b: object) => ({ ...b }));
const kept = vi.fn();
const latest = vi.fn();
vi.mock("@/lib/live/recent", () => ({ niftyRecent: (u: string) => latest(u) }));
vi.mock("@/lib/live/record", () => ({ keep: (...a: unknown[]) => kept(...a) }));
vi.mock("@/auth", () => ({ auth: () => session() }));
vi.mock("@/lib/engine", () => ({ EngineError: class extends Error {}, engine: { morning: (b: object) => morning(b) } }));
vi.mock("@/lib/research/tools", () => ({ lockStart: (...a: unknown[]) => lock(...a) }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, fn: () => unknown) => fn() }));

import { GET } from "../../app/api/markets/morning/route";

const ask = (q: string) => GET(new Request("http://x/api/markets/morning?" + q));

beforeEach(() => { session.mockReturnValue({ user: { id: "u1" } }); lock.mockResolvedValue(null); morning.mockClear(); });

describe("the 9:15 card's read", () => {
  it("fits only before a held back date, while today stays today", async () => {
    lock.mockResolvedValue("2024-11-18");
    const data = await (await ask("open=24000")).json();
    expect(lock).toHaveBeenCalledWith("u1", { market: "nse", symbol: "NIFTY" });
    expect(data).toMatchObject({ frozen_before: "2024-11-18", locked_from: "2024-11-18", open: 24000 });
    expect(data.today > "2024-11-18").toBe(true);
    expect(kept).toHaveBeenCalledWith("u1", expect.objectContaining({ kind: "morning" }), "2024-11-18");
  });
  it("fits up to yesterday when nothing is held back", async () => {
    const data = await (await ask("open=24000")).json();
    expect(data.frozen_before).toBe(data.today);
    expect(data.locked_from).toBeNull();
  });
  it("sends ICICI's latest finished sessions for the engine to read", async () => {
    latest.mockResolvedValueOnce({ nifty: [{ at: 1 }], vix: [{ at: 2 }] });
    await ask("open=24000");
    expect(latest).toHaveBeenCalledWith("u1");
    expect(morning).toHaveBeenCalledWith(expect.objectContaining({ recent: { nifty: [{ at: 1 }], vix: [{ at: 2 }] } }));
  });
  it("needs a signed in user and a sound open", async () => {
    for (const q of ["", "open=0", "open=abc", "open=24000&today=2020-01-01"]) expect((await ask(q)).status).toBe(400);
    session.mockReturnValue(null);
    expect((await ask("open=24000")).status).toBe(401);
    expect(morning).not.toHaveBeenCalled();
  });
});
