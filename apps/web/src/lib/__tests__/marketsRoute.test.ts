import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const session = vi.fn(), lock = vi.fn();
vi.mock("@/auth", () => ({ auth: () => session() }));
vi.mock("@/lib/engine", () => ({ EngineError: class extends Error {} }));
vi.mock("@/lib/research/tools", () => ({ lockStart: (...a: unknown[]) => lock(...a) }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, fn: () => unknown) => fn() }));

import { marketsRoute } from "../live/marketsRoute";

const run = vi.fn(async (b: { before: string }) => ({ before: b.before }));
const get = marketsRoute(z.coerce.number().int().min(1).max(63), "days", run);
const ask = (q: string) => get(new Request("http://x/api/markets/outlook?" + q));

beforeEach(() => { session.mockReturnValue({ user: { id: "u1" } }); lock.mockResolvedValue(null); run.mockClear(); });

describe("reads of past sessions", () => {
  it("never read from a held back date on", async () => {
    lock.mockResolvedValue("2025-03-03");
    const r = await ask("market=nse&symbol=NIFTY&days=4");
    expect(await r.json()).toEqual({ before: "2025-03-03", locked_from: "2025-03-03" });
  });
  it("leave out the India session in progress, and count it once it has closed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = async (iso: string, market = "nse") => {
      vi.setSystemTime(new Date(iso));
      return (await (await ask(`market=${market}&symbol=NIFTY&days=4`)).json()).before;
    };
    expect(await at("2026-12-24T15:29:00+05:30")).toBe("2026-12-24");
    expect(await at("2026-12-24T15:30:00+05:30")).toBe("2026-12-25");
    expect(await at("2026-12-25T00:10:00+05:30")).toBe("2026-12-25");
    expect(await at("2026-12-24T20:00:00+05:30", "cme")).toBe("2026-12-24");       // only India is known to have closed
    vi.useRealTimers();
  });
  it("need a signed in user and sound input", async () => {
    expect((await ask("market=nse&symbol=NIFTY&days=99")).status).toBe(400);
    session.mockReturnValue(null);
    expect((await ask("market=nse&symbol=NIFTY&days=4")).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });
});
