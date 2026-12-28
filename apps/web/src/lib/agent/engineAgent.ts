import "server-only";
/**
 * The research chat agent that runs on the engine (services/engine/engine/qa_agent.py, built on Pydantic AI).
 * It loads stored data, writes pandas code, runs it in a locked child process and answers from what the code printed.
 * The free model keys go with each question, so the engine keeps none.
 */
import { engine, EngineError } from "../engine";
import type { Provider } from "../agentProviders";
import type { Held } from "../research/held";
import type { AgentLive, AgentReply, AgentStep, ChatMessage } from "./types";

type EngineReply = { ok: boolean; text?: string; error?: string; steps?: AgentStep[]; provider?: string | null; providers?: string[] };

const PROVIDERS = new Set<Provider>(["gemini", "gemini_lite", "groq", "sambanova", "openrouter", "cloudflare"]);

/** On unless AGENT_MODE=desk, which brings back the older five stage desk agent. */
export const engineAgentOn = () => process.env.AGENT_MODE?.trim() !== "desk";

/** The model keys the engine may use: only the free ones this app already holds. */
export function modelKeys(env: Record<string, string | undefined>) {
  const keys: Record<string, string> = {};
  for (const k of ["GEMINI_API_KEY", "GROQ_API_KEY", "SAMBANOVA_API_KEY", "OPENROUTER_API_KEY", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]) {
    const v = env[k]?.trim();
    if (v) keys[k] = v;
  }
  return keys;
}

/** The last 40 messages, oldest first, so a follow up keeps its context. */
export function forEngine(history: ChatMessage[]) {
  return history.filter((m) => m.content.trim()).slice(-40).map((m) => ({ role: m.role, content: m.content.slice(0, 60_000) }));
}

export async function askEngineAgent(history: ChatMessage[], env: Record<string, string | undefined>, rules: string[] = [], live?: AgentLive, held: Held[] = []): Promise<AgentReply> {
  const keys = modelKeys(env);
  if (!keys.GEMINI_API_KEY && !keys.GROQ_API_KEY && !keys.CLOUDFLARE_API_TOKEN)
    return { ok: false, error: "No free model key is set. Add GEMINI_API_KEY or GROQ_API_KEY to the web project and redeploy.", steps: [] };
  let r: EngineReply;
  try {
    r = await engine.agentAsk({ messages: forEngine(history), keys, rules: rules.slice(0, 30), held });
  } catch (e) {
    return { ok: false, error: e instanceof EngineError ? e.message : "The quant engine did not answer.", steps: [] };
  }
  const steps = r.steps ?? [];
  steps.forEach((s) => live?.step(s));
  if (!r.ok || !r.text) return { ok: false, error: r.error ?? "The agent stopped without an answer. Try again.", steps };
  // Every model that took part, in order, so a switch after a limit shows as "answered by Gemini Flash and Groq".
  const named = r.providers?.length ? r.providers : r.provider ? [r.provider] : [];
  const provider = named.filter((p): p is Provider => PROVIDERS.has(p as Provider));
  return { ok: true, text: r.text, providers: provider, steps };
}
