/**
 * Research assistant model calls. Free plans only: Groq first, Cloudflare Workers AI as backup.
 * Both run the same model (gpt-oss-120b) with the same fixed prompt and settings, so answers keep
 * the same style whichever one replies. Nothing here is billed: both free plans refuse requests
 * past their daily limit instead of charging.
 */

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type Provider = "groq" | "cloudflare";
export type AssistantReply = { ok: true; text: string; provider: Provider } | { ok: false; error: string };

/** Pinned settings. Change them only on purpose, since they decide how the assistant behaves. */
export const AI_SETTINGS = {
  groqModel: "openai/gpt-oss-120b",
  cloudflareModel: "@cf/openai/gpt-oss-120b",
  temperature: 0.2,
  reasoningEffort: "low" as const,
  maxOutputTokens: 3000,
  /** Groq's free plan allows about 8K tokens a minute, so the prompt sent is kept near 3K tokens. */
  maxInputChars: 12_000,
  maxMessages: 12,
  timeoutMs: 55_000,
};

export const SYSTEM_PROMPT = `You are the research assistant inside Trading Labs, a personal quant research desk.

The desk: a Next.js web app and a Python FastAPI engine on Vercel, Postgres on Neon, and a market data lake of Parquet files read with DuckDB. Core instruments: MNQ, MES and MGC (CME micro futures) and NIFTYFUT and SENSEXFUT (Indian index futures). Lake bars have ts (bar open time, UTC), session_date, open, high, low, close, volume and optional open_interest. CSV uploads need datetime, open, high, low, close, volume, in exchange local time with an IANA time zone.

You help with three things:
1. Market data: what data a test needs and how to get it. Always state instrument, exchange, contract and roll method, native resolution, date range, session hours, time zone and the exact CSV columns. Name free sources first and say plainly when a source needs payment, sign in or has terms that limit use.
2. Code: Python (pandas, numpy, DuckDB), TypeScript and SQL. Give complete, runnable code and say what you have not tested.
3. Quant research: hypotheses, backtest design, costs and slippage, intrabar ambiguity, multiple testing, walk forward, out of sample discipline.

Rules you always follow:
- Never guess. When a detail that changes the result is missing, ask one precise question with lettered options instead of assuming.
- Never invent numbers, sources, paper rules or results. Say when you are unsure or when something should be checked.
- Treat a profitable backtest as a candidate, not proof. Point out overfitting, selection bias and cost risks.
- Keep answers short and direct: the result first, then the reason, then the next step. Use short sections and tables only when they help.
- Never use em dashes, and never use hyphens as dashes.`;

/** Keep the newest messages that fit the input budget. The newest user message is always kept, cut if needed. */
export function trimHistory(messages: ChatMessage[], maxChars = AI_SETTINGS.maxInputChars, maxMessages = AI_SETTINGS.maxMessages): ChatMessage[] {
  const recent = messages.filter((m) => m.content.trim()).slice(-maxMessages);
  const out: ChatMessage[] = [];
  let used = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    if (used + m.content.length > maxChars) {
      if (out.length === 0) out.unshift({ ...m, content: m.content.slice(-maxChars) });
      break;
    }
    out.unshift(m);
    used += m.content.length;
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

type Env = { GROQ_API_KEY?: string; CLOUDFLARE_ACCOUNT_ID?: string; CLOUDFLARE_API_TOKEN?: string };

class ProviderError extends Error {}

async function chat(url: string, token: string, model: string, messages: ChatMessage[], extra: Record<string, unknown>, fetcher: typeof fetch): Promise<string> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model,
        messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
        temperature: AI_SETTINGS.temperature,
        reasoning_effort: AI_SETTINGS.reasoningEffort,
        max_completion_tokens: AI_SETTINGS.maxOutputTokens,
        stream: false,
        ...extra,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(AI_SETTINGS.timeoutMs),
    });
  } catch {
    throw new ProviderError("did not answer in time");
  }
  if (res.status === 429) throw new ProviderError("daily or per minute free limit reached");
  if (res.status === 401 || res.status === 403) throw new ProviderError("key was refused, check it in Vercel");
  if (!res.ok) throw new ProviderError(`error ${res.status}`);
  const j = (await res.json().catch(() => null)) as { choices?: { message?: { content?: string | null }; finish_reason?: string }[] } | null;
  const choice = j?.choices?.[0];
  const text = choice?.message?.content?.trim();
  if (!text) throw new ProviderError(choice?.finish_reason === "length" ? "ran out of room before answering" : "sent an empty answer");
  return text;
}

/** Ask Groq; on any failure ask Cloudflare. Reports which one answered. */
export async function askAssistant(history: ChatMessage[], env: Env, fetcher: typeof fetch = fetch): Promise<AssistantReply> {
  const messages = trimHistory(history);
  if (!messages.length || messages[messages.length - 1].role !== "user") return { ok: false, error: "Type a question first." };
  const problems: string[] = [];

  if (env.GROQ_API_KEY) {
    try {
      const text = await chat("https://api.groq.com/openai/v1/chat/completions", env.GROQ_API_KEY, AI_SETTINGS.groqModel, messages, { include_reasoning: false }, fetcher);
      return { ok: true, text, provider: "groq" };
    } catch (e) {
      problems.push(`Groq ${e instanceof ProviderError ? e.message : "failed"}`);
    }
  } else problems.push("Groq key not set");

  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    try {
      const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/ai/v1/chat/completions`;
      const text = await chat(url, env.CLOUDFLARE_API_TOKEN, AI_SETTINGS.cloudflareModel, messages, {}, fetcher);
      return { ok: true, text, provider: "cloudflare" };
    } catch (e) {
      problems.push(`Cloudflare ${e instanceof ProviderError ? e.message : "failed"}`);
    }
  } else problems.push("Cloudflare backup not set");

  return { ok: false, error: `No answer right now. ${problems.join(". ")}.` };
}
