import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const session = vi.fn(), lock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => session() }));
vi.mock("@/lib/engine", () => ({ EngineError: class extends Error {} }));
vi.mock("@/lib/research/tools", () => ({ lockStart: (...a: unknown[]) => lock(...a) }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, fn: () => unknown) => fn() }));

import { marketsRoute } from "../live/marketsRoute";

const run = vi.fn(async (b: { before: string }) => ({ before: b.before }));
const get = marketsRoute(z.coerce.number().int().min(2).max(30), "days", run);
const ask = (q: string) => get(new Request("http://x/api/markets/outlook?" + q));

beforeEach(() => { session.mockReturnValue({ user: { id: "u1" } }); lock.mockResolvedValue(null); run.mockClear(); });

describe("reads of past sessions", () => {
  it("never read from a held back date on", async () => {
    lock.mockResolvedValue("2025-03-03");
    const r = await ask("market=nse&symbol=NIFTY&days=4");
    expect(await r.json()).toEqual({ before: "2025-03-03", locked_from: "2025-03-03" });
  });
  it("stop before today otherwise", async () => {
    const data = await (await ask("market=nse&symbol=NIFTY&days=4")).json();
    expect(data.locked_from).toBeNull();
    expect(data.before).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it("need a signed in user and sound input", async () => {
    expect((await ask("market=nse&symbol=NIFTY&days=99")).status).toBe(400);
    session.mockReturnValue(null);
    expect((await ask("market=nse&symbol=NIFTY&days=4")).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });
});
