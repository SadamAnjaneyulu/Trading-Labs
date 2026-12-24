import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.fn(), lock = vi.fn(), bars = vi.fn(), intraday = vi.fn(async (b: object) => ({ ...b })), next15 = vi.fn(async (b: object) => ({ ...b }));
const kept = vi.fn();
vi.mock("@/lib/live/recent", () => ({ niftyRecent: async () => undefined }));
vi.mock("@/lib/live/record", () => ({ keep: (...a: unknown[]) => kept(...a) }));
vi.mock("@/auth", () => ({ auth: () => session() }));
vi.mock("@/lib/brokers/store", () => ({ breezeLive: async () => ({ appKey: "k", sessionToken: "t" }) }));
vi.mock("@/lib/engine", () => ({ EngineError: class extends Error {}, engine: { intraday: (b: object) => intraday(b), next15: (b: object) => next15(b) } }));
vi.mock("@/lib/live/sessionBars", () => ({ SessionBarsError: class extends Error { login = false; }, sessionBars: () => bars() }));
vi.mock("@/lib/research/tools", () => ({ lockStart: () => lock() }));
vi.mock("@/lib/slots", () => ({ withEngineSlot: (_: string, fn: () => unknown) => fn() }));

import { GET } from "../../app/api/markets/morning/now/route";
import { GET as NEXT } from "../../app/api/markets/next15/route";

const bar = (iso: string) => ({ at: Date.parse(iso), open: 24000, high: 24010, low: 23990, close: 24005 });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-23T05:00:00Z"), toFake: ["Date"] });
  session.mockReturnValue({ user: { id: "u1" } });
  lock.mockResolvedValue("2024-11-18");
  intraday.mockClear();
});

describe("the read during the day", () => {
  it("sends today's bars only, and fits only before the held back date", async () => {
    bars.mockResolvedValue({ bars: [bar("2026-12-22T09:59:00Z"), bar("2026-12-23T03:45:00Z")] });
    const data = await (await GET()).json();
    expect(data).toMatchObject({ today: "2026-12-23", frozen_before: "2024-11-18", locked_from: "2024-11-18" });
    expect(data.bars).toHaveLength(1);
  });
  it("asks for the next 15 minutes the same way", async () => {
    bars.mockResolvedValue({ bars: [bar("2026-12-23T03:45:00Z")] });
    const data = await (await NEXT()).json();
    expect(data).toMatchObject({ today: "2026-12-23", frozen_before: "2024-11-18" });
    expect(next15).toHaveBeenCalledTimes(1);
    expect(intraday).not.toHaveBeenCalled();
    expect(kept).toHaveBeenLastCalledWith("u1", expect.objectContaining({ kind: "next15" }), "2024-11-18");
  });
  it("does not pass off the last session as today", async () => {
    bars.mockResolvedValue({ bars: [bar("2026-12-22T09:59:00Z")] });
    expect((await GET()).status).toBe(409);
    expect(intraday).not.toHaveBeenCalled();
  });
  it("needs a signed in user", async () => {
    session.mockReturnValue(null);
    expect((await GET()).status).toBe(401);
  });
});
