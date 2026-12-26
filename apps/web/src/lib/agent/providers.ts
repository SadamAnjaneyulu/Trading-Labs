/**
 * The free model providers and the fallback between them: Groq first, then Gemini Flash and Flash-Lite, Cloudflare
 * Workers AI, and Groq's smaller model last. Each per minute limit is waited out; any other failure moves on.
 * Moved unchanged from the old agent: it was the part that worked.
 */
import type { Provider } from "../agentProviders";
import { allowNull } from "../agentSchema";
import { estimateTokens, fitMessages, messagesTokens, type WireMessage } from "../agentTokens";
import { OVERLOADED, TOO_LATE, type Meter } from "../meter";
import { AI_SETTINGS } from "./settings";
import type { Env, ToolCall, Words } from "./types";

export type Target = { provider: Provider; url: string; token: string; model: string; extra: Record<string, unknown> };

/** "broken" is a streamed reply that could not be read: the same provider is asked again without streaming. */
type Failure = "dead" | "retry" | "too_large" | "broken";
export class ProviderError extends Error {
  constructor(message: string, readonly kind: Failure = "dead", readonly waitMs?: number) {
    super(message);
  }
}

/** Seconds, or an HTTP date. Null when the provider does not say. */
function retryAfter(res: Response): number | undefined {
  const v = res.headers.get("retry-after");
  if (!v) return undefined;
  const ms = Number.isFinite(Number(v)) ? Number(v) * 1000 : Date.parse(v) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/** Google gives the wait in the body and not in a header. A daily limit also carries a short one, which means nothing. */
function waitInBody(body: string): number | undefined {
  if (/per[\s_-]?day/i.test(body)) return undefined;
  const s = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body)?.[1] ?? /retry in (\d+(?:\.\d+)?)\s*s/i.exec(body)?.[1];
  return s === undefined ? undefined : Math.ceil(Number(s) * 1000);
}

export function targets(env: Env): Target[] {
  const t: Target[] = [];
  if (env.GROQ_API_KEY)
    t.push({ provider: "groq", url: "https://api.groq.com/openai/v1/chat/completions", token: env.GROQ_API_KEY, model: AI_SETTINGS.groqModel, extra: { include_reasoning: false } });
  // The same model as Groq's on a second free host, before the other models: it reads a question the same way.
  if (env.SAMBANOVA_API_KEY)
    t.push({ provider: "sambanova", url: "https://api.sambanova.ai/v1/chat/completions", token: env.SAMBANOVA_API_KEY, model: AI_SETTINGS.sambanovaModel, extra: {} });
  if (env.GEMINI_API_KEY) {
    const gemini = { url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", token: env.GEMINI_API_KEY, extra: {} };
    t.push({ ...gemini, provider: "gemini", model: AI_SETTINGS.geminiModel }, { ...gemini, provider: "gemini_lite", model: AI_SETTINGS.geminiLiteModel });
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    t.push({
      provider: "cloudflare",
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/ai/v1/chat/completions`,
      token: env.CLOUDFLARE_API_TOKEN, model: AI_SETTINGS.cloudflareModel, extra: {},
    });
  if (env.OPENROUTER_API_KEY)
    t.push({ provider: "openrouter", url: "https://openrouter.ai/api/v1/chat/completions", token: env.OPENROUTER_API_KEY, model: AI_SETTINGS.openrouterModel, extra: {} });
  if (env.GROQ_API_KEY) t.push({ ...t.find((x) => x.provider === "groq")!, provider: "groq_small", model: AI_SETTINGS.groqSmallModel });
  return t;
}

export const timeoutFor = (p: Provider) => (p === "gemini" ? AI_SETTINGS.geminiTimeoutMs : AI_SETTINGS.timeoutMs);
export const isGemini = (p: Provider) => p === "gemini" || p === "gemini_lite";

/**
 * Gemini refuses a tool call it did not sign, such as one another model made earlier in this question, unless it
 * carries Google's documented stand in. The other providers do not know the field at all.
 */
function forProvider(messages: WireMessage[], provider: Provider): unknown[] {
  return messages.map((m) => {
    // A picture goes as a second part of the message, in the shape the OpenAI style endpoints read.
    if (m.role === "user" && m.image) return { role: "user", content: [{ type: "text", text: m.content }, { type: "image_url", image_url: { url: m.image } }] };
    if (m.role !== "assistant" || !("tool_calls" in m) || !m.tool_calls) return m;
    const calls = (m.tool_calls as ToolCall[]).map(({ extra_content, ...c }, i) => {
      if (!isGemini(provider)) return c;
      // Only the first call of a step is signed.
      const signed = extra_content ?? (i === 0 ? { google: { thought_signature: "skip_thought_signature_validator" } } : undefined);
      return signed ? { ...c, extra_content: signed } : c;
    });
    return { ...m, tool_calls: calls };
  });
}

/** Some chat templates accept a system message only in first place, so the opening ones become one. */
function joinSystem(messages: WireMessage[]): WireMessage[] {
  const n = messages.findIndex((m) => m.role !== "system");
  if (n < 2) return messages;
  return [{ role: "system", content: messages.slice(0, n).map((m) => m.content).join("\n\n") }, ...messages.slice(n)];
}

type Usage = { prompt_tokens?: number; completion_tokens?: number };
type ModelReply = { content: string; toolCalls: ToolCall[]; usage?: Usage };

/** The tool definitions sent with one request, or none when the model must answer in words. */
export type Tools = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }[] | null;

/** Which setting Groq refused, such as "end: expected string, but got null". Only the name and the types, never a value. */
const refusedSetting = (body: string) => {
  const m = /`\/?([\w/]{1,40})`:\s*(expected [a-z]+, but got [a-z]+)/i.exec(body.replaceAll("\\", ""));
  return m ? ` (${m[1]}: ${m[2]})` : "";
};
const badToolCall = (text: string) => /tool_use_failed|tool call validation|output_parse_failed|failed_generation/i.test(text);
const late = () => new ProviderError(TOO_LATE);

type Chunk = {
  error?: unknown;
  choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string }; extra_content?: unknown }[] }; finish_reason?: string | null }[];
  usage?: Usage | null;
  x_groq?: { usage?: Usage };
};

/** A reply sent as server sent events: words are passed on as they land and tool calls are put back together. */
async function readStream(res: Response, onText: (delta: string) => void, signal: AbortSignal) {
  let content = "", finish: string | undefined, done = false, buffer = "", usage: Usage | undefined;
  const calls: ToolCall[] = [];
  const take = (line: string) => {
    if (done || !line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data === "[DONE]") { done = true; return; }
    const j = JSON.parse(data) as Chunk;
    if (j.error) throw new ProviderError(`could not form a valid tool call${refusedSetting(JSON.stringify(j.error))}`, badToolCall(JSON.stringify(j.error)) ? "retry" : "broken");
    usage = j.usage ?? j.x_groq?.usage ?? usage;
    const choice = j.choices?.[0];
    if (choice?.delta?.content) {
      content += choice.delta.content;
      onText(choice.delta.content);
    }
    for (const d of choice?.delta?.tool_calls ?? []) {
      let i = d.index ?? (d.id ? calls.length : Math.max(0, calls.length - 1));
      // Some providers number parallel calls alike: a new id is a new call.
      if (d.id && calls[i]?.id && calls[i].id !== d.id) i = calls.length;
      const call = (calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
      if (d.extra_content) call.extra_content = d.extra_content;
      if (d.id) call.id = d.id;
      if (d.function?.name) call.function.name = d.function.name;
      call.function.arguments += d.function?.arguments ?? "";
    }
    if (choice?.finish_reason) finish = choice.finish_reason;
  };
  try {
    const reader = res.body!.getReader(), decoder = new TextDecoder();
    while (!done) {
      const part = await reader.read();
      buffer += part.done ? "\n" : decoder.decode(part.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      lines.forEach(take);
      if (part.done) break;
    }
    void reader.cancel().catch(() => null);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw signal.aborted ? late() : new ProviderError("sent a reply that could not be read", "broken");
  }
  if (!done && !finish) throw new ProviderError("stopped in the middle of its reply", "broken");
  // A call sent without an id is given one, so its result can point back to it.
  calls.forEach((c, i) => { if (c.function.name && !c.id) c.id = `call_${i}_${Date.now().toString(36)}`; });
  return { content, toolCalls: calls.filter((c) => c.id && c.function.name), finish, usage };
}

/** The conversation cut to what this provider takes, and what that costs about. */
export function prepare(t: Target, messages: WireMessage[], offered: Tools, requestTokens: number) {
  const tools = offered && t.provider.startsWith("groq") ? allowNull(offered) : offered;
  const output = isGemini(t.provider) ? AI_SETTINGS.geminiOutputTokens : AI_SETTINGS.maxOutputTokens;
  const toolTokens = tools ? estimateTokens(JSON.stringify(tools)) : 0;
  const fitted = fitMessages(messages, requestTokens - output - toolTokens);
  return { fitted, output, tools, tokens: messagesTokens(fitted) + toolTokens };
}

async function callModel(t: Target, request: ReturnType<typeof prepare>, fetcher: typeof fetch, timeout: number,
  onText?: (delta: string) => void): Promise<ModelReply> {
  const { fitted, output, tools } = request;
  const signal = AbortSignal.timeout(timeout);
  let res: Response;
  try {
    res = await fetcher(t.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${t.token}` },
      body: JSON.stringify({
        model: t.model,
        messages: forProvider(isGemini(t.provider) ? joinSystem(fitted) : fitted, t.provider),
        temperature: AI_SETTINGS.temperature,
        reasoning_effort: AI_SETTINGS.reasoningEffort,
        [isGemini(t.provider) || t.provider === "sambanova" ? "max_tokens" : "max_completion_tokens"]: output,
        stream: Boolean(onText),
        ...(tools ? { tools, tool_choice: "auto" } : {}),
        ...t.extra,
      }),
      cache: "no-store",
      signal,
    });
  } catch {
    throw late();
  }
  if (res.status === 429) {
    const wait = retryAfter(res) ?? waitInBody(await res.text().catch(() => ""));
    if (wait !== undefined && wait <= AI_SETTINGS.maxWaitMs) throw new ProviderError("quota reached", "retry", wait);
    throw new ProviderError("quota reached");
  }
  if (res.status === 401 || res.status === 403) throw new ProviderError("key was refused, check it in Vercel");
  if (res.status === 413) throw new ProviderError("request too large for the free plan", "too_large");
  if (res.status === 400) {
    // Groq refuses a tool call the model wrote badly. Asking again usually gives a valid one.
    const body = await res.text().catch(() => "");
    // Kept in the server log: without the refused reply the cause cannot be found.
    console.warn(`[agent] ${t.provider} refused the request: ${body.slice(0, 1_000)}`);
    // Google answers a bad key with 400.
    if (/API_KEY_INVALID|API key not valid/i.test(body)) throw new ProviderError("key was refused, check it in Vercel");
    if (badToolCall(body)) throw new ProviderError(`could not form a valid tool call${refusedSetting(body)}`, "retry");
    // The code is stored with the call, so the next refusal can be traced after the server log is gone.
    const code = /"(?:code|status|type)"\s*:\s*"([a-z_]{3,40})"/i.exec(body)?.[1];
    throw new ProviderError(`refused the request${code ? ` (${code})` : ""}`, onText ? "broken" : "retry");
  }
  if (res.status === 503 || res.status === 529) throw new ProviderError(`${OVERLOADED} (error ${res.status})`);
  if (!res.ok) throw new ProviderError(`error ${res.status}`);

  let content: string, toolCalls: ToolCall[], finish: string | undefined, usage: Usage | undefined;
  // A provider may answer in one piece even when asked to stream.
  const streamed = Boolean(onText && res.body && res.headers.get("content-type")?.includes("text/event-stream"));
  if (streamed) {
    ({ content, toolCalls, finish, usage } = await readStream(res, onText!, signal));
    content = content.trim();
  } else {
    const j = (await res.json().catch(() => null)) as
      | { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[]; usage?: Usage }
      | null;
    const choice = j?.choices?.[0];
    content = typeof choice?.message?.content === "string" ? choice.message.content.trim() : "";
    const rawCalls = choice?.message?.tool_calls;
    toolCalls = Array.isArray(rawCalls) ? rawCalls.filter(c =>
      c?.type === "function" && typeof c.id === "string" && typeof c.function?.name === "string" &&
      typeof c.function.arguments === "string") : [];
    finish = choice?.finish_reason;
    usage = j?.usage;
  }
  if (!content && !toolCalls.length)
    throw new ProviderError(finish === "length" ? "ran out of room before answering" : "sent an empty answer", streamed ? "broken" : "dead");
  return { content, toolCalls, usage };
}

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What one question has learned about each provider: given up on, waiting for a limit, or already retried. */
export type Health = { dead: Set<Provider>; readyAt: Map<Provider, number>; retried: Set<string>; problems: Map<Provider, string>;
  /** Providers whose streamed reply could not be read in this question. */
  plain: Set<Provider> };

/** One call, counted against the provider's allowance and recorded however it ends. */
export async function metered(meter: Meter | undefined, t: Target, request: ReturnType<typeof prepare>, fetcher: typeof fetch, timeout: number,
  onText?: (delta: string) => void): Promise<ModelReply> {
  const slot = await meter?.reserve(t.provider, t.model, request.tokens);
  if (slot && "wait" in slot) {
    if (slot.busy) throw new ProviderError("was overloaded a few minutes ago, so it is left out for now");
    if (slot.kept) throw new ProviderError("has used the half of today's free allowance that tests may use; the rest is kept for the chat");
    if (slot.wait <= AI_SETTINGS.maxWaitMs) throw new ProviderError("is at its free limit for this minute", "retry", slot.wait);
    throw new ProviderError("has used up its free allowance for today");
  }
  const start = Date.now();
  const record = (outcome: string, reply?: ModelReply) => slot?.done({
    outcome, ms: Date.now() - start,
    tokensIn: reply?.usage?.prompt_tokens ?? request.tokens,
    tokensOut: reply?.usage?.completion_tokens ?? (reply ? estimateTokens(reply.content + reply.toolCalls.map((c) => c.function.arguments).join("")) : 0),
    estimated: reply?.usage?.prompt_tokens === undefined,
  });
  try {
    const reply = await callModel(t, request, fetcher, timeout, onText);
    await record("ok", reply);
    return reply;
  } catch (e) {
    await record(e instanceof ProviderError ? e.message : "failed");
    throw e;
  }
}

/**
 * The first provider that answers. One that asks for a short wait is used again after it, so a per minute limit
 * slows a question down instead of ending it. Any other failure rules a provider out for the rest of the question.
 */
export async function callAny(ts: Target[], h: Health, messages: WireMessage[], tools: Tools, fetcher: typeof fetch, deadline: number, wait: typeof pause, words?: Words, meter?: Meter) {
  const size = new Map<Provider, number>();
  for (;;) {
    const live = ts.filter((t) => !h.dead.has(t.provider));
    if (!live.length) return null;
    const now = Date.now();
    const t = live.find((x) => (h.readyAt.get(x.provider) ?? 0) <= now);
    if (!t) {
      const next = Math.min(...live.map((x) => h.readyAt.get(x.provider) ?? 0));
      if (next + 5_000 > deadline) return null;
      await wait(next - now);
      // The wait may end a moment early, or be a stand in in tests.
      for (const x of live) if ((h.readyAt.get(x.provider) ?? 0) <= next) h.readyAt.delete(x.provider);
      continue;
    }
    const timeout = Math.min(timeoutFor(t.provider), deadline - now);
    if (timeout <= 0) return null;
    try {
      const onText = words && !h.plain.has(t.provider) ? words.text : undefined;
      const budget = size.get(t.provider) ?? (isGemini(t.provider) ? AI_SETTINGS.geminiRequestTokens : AI_SETTINGS.requestTokens);
      return { reply: await metered(meter, t, prepare(t, messages, tools, budget), fetcher, timeout, onText), provider: t.provider };
    } catch (e) {
      const err = e instanceof ProviderError ? e : new ProviderError("failed");
      words?.reset();
      h.problems.set(t.provider, err.message);
      if (err.kind === "broken") {
        h.plain.add(t.provider);
        continue;
      }
      if (err.kind === "retry" && err.waitMs !== undefined) {
        h.readyAt.set(t.provider, Date.now() + err.waitMs + 500);
        continue;
      }
      const key = `${t.provider}:${err.kind}`;
      if (err.kind === "dead" || h.retried.has(key)) h.dead.add(t.provider);
      else {
        h.retried.add(key);
        if (err.kind === "too_large") size.set(t.provider, AI_SETTINGS.requestTokens - 1_200);
      }
    }
  }
}

/** A fresh record of how each provider is doing, for one question. */
export const freshHealth = (): Health => ({ dead: new Set(), readyAt: new Map(), retried: new Set(), problems: new Map(), plain: new Set() });

export const NO_KEY = "Set GROQ_API_KEY, GEMINI_API_KEY, SAMBANOVA_API_KEY or OPENROUTER_API_KEY in the Vercel web project, then redeploy.";

/** The providers that have a key, in the order they are tried. */
export const configured = (env: Env): Provider[] => targets(env).map((t) => t.provider);

export function parseArgs(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return null;
  }
}
