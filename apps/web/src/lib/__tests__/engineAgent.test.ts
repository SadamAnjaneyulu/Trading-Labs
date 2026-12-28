import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
const agentAsk = vi.fn();
vi.mock("../engine", () => ({ engine: { agentAsk: (b: unknown) => agentAsk(b) }, EngineError: class extends Error {} }));

import { askEngineAgent, engineAgentOn, forEngine, modelKeys } from "../agent/engineAgent";
import { chatReadRuns } from "../research/chatSeen";
import { shownBy } from "../research/seenDays";

describe("engine agent", () => {
  it("sends only the free model keys it knows", () => {
    expect(modelKeys({ GEMINI_API_KEY: " g ", GROQ_API_KEY: "", DATABASE_URL: "secret", ENGINE_TOKEN: "t" })).toEqual({ GEMINI_API_KEY: "g" });
  });

  it("keeps the newest 40 messages in order and drops empty ones", () => {
    const h = Array.from({ length: 45 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `m${i}` }));
    const out = forEngine([...h, { role: "assistant", content: "  " }]);
    expect(out).toHaveLength(40);
    expect(out[0].content).toBe("m5");
    expect(out.at(-1)!.content).toBe("m44");
  });

  it("is on unless AGENT_MODE=desk", () => {
    vi.stubEnv("AGENT_MODE", "");
    expect(engineAgentOn()).toBe(true);
    vi.stubEnv("AGENT_MODE", "desk");
    expect(engineAgentOn()).toBe(false);
    vi.unstubAllEnvs();
  });

  it("passes the answer, the steps and the model on", async () => {
    agentAsk.mockResolvedValueOnce({ ok: true, text: "12.53%", provider: "gemini", steps: [{ tool: "run_python", args: {}, ok: true }] });
    const seen: unknown[] = [];
    const r = await askEngineAgent([{ role: "user", content: "vol?" }], { GEMINI_API_KEY: "g" }, ["no filler"], { text: () => {}, reset: () => {}, step: (s) => seen.push(s) });
    expect(r).toEqual({ ok: true, text: "12.53%", providers: ["gemini"], steps: [{ tool: "run_python", args: {}, ok: true }] });
    expect(seen).toHaveLength(1);
    expect(agentAsk).toHaveBeenCalledWith({ messages: [{ role: "user", content: "vol?" }], keys: { GEMINI_API_KEY: "g" }, rules: ["no filler"], held: [] });
  });

  it("says plainly when no key is set or the engine fails", async () => {
    expect(await askEngineAgent([{ role: "user", content: "x" }], {})).toMatchObject({ ok: false, error: expect.stringContaining("No free model key") });
    agentAsk.mockResolvedValueOnce({ ok: false, error: "Every free model failed", steps: [] });
    expect(await askEngineAgent([{ role: "user", content: "x" }], { GROQ_API_KEY: "k" })).toMatchObject({ ok: false, error: "Every free model failed" });
  });
});

describe("what the chat read", () => {
  const read = [{ market: "cme", symbol: "ES", from: "2021-12-28", to: "2024-12-27", tries: 468 }];
  const reply = () => agentAsk.mockResolvedValueOnce({ ok: true, text: "done", steps: [], read });

  it("is recorded before the answer is shown, and no answer is shown when it cannot be", async () => {
    reply();
    const record = vi.fn(async () => {});
    const ask = (r: typeof record) => askEngineAgent([{ role: "user", content: "es?" }], { GEMINI_API_KEY: "g" }, [], undefined, [], r);
    expect(await ask(record)).toMatchObject({ ok: true, text: "done" });
    expect(record).toHaveBeenCalledWith(read);
    reply();
    expect(await ask(vi.fn(async () => { throw new Error("db down"); }))).toMatchObject({ ok: false, error: expect.stringContaining("recorded as seen") });
  });

  it("becomes runs that count as tries and mark the days seen", () => {
    const [run] = chatReadRuns("u", "c", "  every 5\n minutes on ES  ", read);
    expect(run).toMatchObject({ userId: "u", label: "Agent chat: every 5 minutes on ES", combinations: 468, dataset: { market: "cme", symbol: "ES", from: "2021-12-28", to: "2024-12-27" } });
    expect(shownBy(run)).toEqual([expect.objectContaining({ rule: null, first: "2021-12-28", last: "2024-12-27" })]);
    expect(shownBy(chatReadRuns("u", "c", "q", [{ ...read[0], market: "nse", symbol: "*" }])[0])[0].instrument).toBe("nse/*");
  });
});
