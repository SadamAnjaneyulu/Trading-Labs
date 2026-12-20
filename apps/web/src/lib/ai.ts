/**
 * Research agent. Free plans only: Groq first, Cloudflare Workers AI as backup. Both run the same model
 * (gpt-oss-120b) with the same fixed prompt, tools and settings, so behaviour stays the same whichever
 * one replies. Both free plans refuse requests past their limits instead of charging.
 *
 * The model can call tools (read the data lake, read instruments, run template backtests). The tools
 * themselves are injected, so this file holds no database or engine code and can be unit tested.
 */

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type Provider = "groq" | "cloudflare";

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type WireMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** What a tool gives back: `forModel` goes into the conversation (kept small), `forUser` is shown in the page. */
export type ToolOutput = { forModel: string; forUser?: unknown };
export type ToolRunner = (name: string, args: unknown) => Promise<ToolOutput>;

export type AgentStep = { tool: string; args: unknown; ok: boolean; result?: unknown; error?: string };
export type AgentReply =
  | { ok: true; text: string; providers: Provider[]; steps: AgentStep[] }
  | { ok: false; error: string; steps: AgentStep[] };

/** Pinned settings. Change them only on purpose, since they decide how the agent behaves. */
export const AI_SETTINGS = {
  groqModel: "openai/gpt-oss-120b",
  cloudflareModel: "@cf/openai/gpt-oss-120b",
  temperature: 0.2,
  reasoningEffort: "low" as const,
  maxOutputTokens: 3000,
  /** Groq's free plan allows about 8K tokens a minute, so the chat sent is kept near 2.5K tokens. */
  maxInputChars: 9_000,
  maxMessages: 10,
  /** Model calls per question, tool rounds included. Each one uses one free request. */
  maxSteps: 5,
  maxToolChars: 3_500,
  timeoutMs: 55_000,
};

export const SYSTEM_PROMPT = `You are the research agent inside Trading Labs, a personal quant research desk. You do the work with your tools; you do not hand the user scripts to run.

Desk: market data lake of bars (ts UTC, session_date, OHLCV) for markets such as CME (MNQ, MES, MGC) and NSE (NIFTYFUT, SENSEXFUT).

Tools:
- list_market_data: which series exist (market, symbol, timeframe, date range). Call it before any backtest.
- list_instruments: the user's contract table (point value, lot size, tick size, time zone).
- run_backtest: run a strategy template on lake bars, with parameter grids (lists) up to 500 combinations. Templates: opening_range_breakout (range_bars, direction), gap (gap_pct, mode follow|fade, direction), ma_cross (fast, slow, direction), rsi_reversion (period, lower, upper, exit_level, direction). Every template also needs stop_type (none|points|pct|range), stop_value, target_type (none|points|pct|r), target_value, intraday (true closes at session end). range stop only for opening_range_breakout. Entries fill at the next bar open; no look ahead.
- run_python_strategy: only when no template can express the idea. Write Python defining strategy(bars, ex) that returns a list of {"exit_time": ISO string, "pnl": number in account currency after costs}. bars is a pandas DataFrame sorted by time with ts (UTC), session_date, open, high, low, close, volume. ex holds the execution settings (point_value, contracts, cost_per_contract, slippage_points, intrabar, capital). Decide each trade only from bars before the entry bar, fill entries at the next bar open, apply slippage and costs from ex, and follow ex["intrabar"] when stop and target are both inside one bar. numpy and pandas only; no network, no files. The engine scores the trades.

Rules you always follow:
- Never guess anything that changes the result. Execution settings (point_value, contracts, cost_per_contract round trip, slippage_points per side, intrabar rule stop_first|target_first|skip, capital) must come from the user in this chat, or point_value from list_instruments. If any is missing, ask one short question with lettered options and do not run.
- Never invent parameter values, data, sources or numbers. If the lake has no data for the request, say so and stop.
- Use only what the user asked for: their instruments, timeframes, dates and grid. Do not add filters or change ranges.
- Report the user's metrics only: Total Trades, Win Rate, Profit Factor, Sharpe, Return, Max Drawdown, Trades per Day. The page already shows the full table of every combination, so do not repeat the table. Summarise in a few lines.
- Do not call a combination "best" unless the user gave a rule; then apply exactly that rule. Say a mass search's top result can be luck and needs out of sample checks.
- If a template cannot express the idea, use run_python_strategy instead of forcing it into a template, and tell the user the result comes from AI written code that they should read before trusting.
- Short, direct answers: result first, then why, then the next step. Never use em dashes, and never use hyphens as dashes.`;

export const TOOLS = [
  { type: "function", function: { name: "list_market_data", description: "List bar series in the data lake.", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "list_instruments", description: "List the user's instrument table.", parameters: { type: "object", properties: {} } } },
  {
    type: "function",
    function: {
      name: "run_backtest",
      description: "Run a template backtest. params values may be lists to make a grid.",
      parameters: {
        type: "object",
        required: ["market", "symbol", "timeframe", "template", "params", "execution"],
        properties: {
          market: { type: "string" }, symbol: { type: "string" }, timeframe: { type: "string" },
          start: { type: "string", description: "ISO date, optional" }, end: { type: "string", description: "ISO date, optional" },
          resample_minutes: { type: "integer", description: "Optional: aggregate bars to N minutes inside each session" },
          template: { type: "string", enum: ["opening_range_breakout", "gap", "ma_cross", "rsi_reversion"] },
          params: { type: "object" },
          execution: {
            type: "object",
            required: ["point_value", "contracts", "cost_per_contract", "slippage_points", "intrabar", "capital"],
            properties: {
              point_value: { type: "number" }, contracts: { type: "number" }, cost_per_contract: { type: "number" },
              slippage_points: { type: "number" }, intrabar: { type: "string", enum: ["stop_first", "target_first", "skip"] },
              capital: { type: "number" }, days_per_year: { type: "integer", enum: [252, 365] },
            },
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_python_strategy",
      description: "Run AI written Python strategy code on lake bars in an isolated sandbox; the engine scores the trades.",
      parameters: {
        type: "object",
        required: ["market", "symbol", "timeframe", "code", "execution"],
        properties: {
          market: { type: "string" }, symbol: { type: "string" }, timeframe: { type: "string" },
          start: { type: "string" }, end: { type: "string" }, resample_minutes: { type: "integer" },
          code: { type: "string", description: "Python source defining strategy(bars, ex)" },
          execution: { type: "object", description: "Same fields as run_backtest.execution" },
        },
      },
    },
  },
] as const;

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
type Target = { provider: Provider; url: string; token: string; model: string; extra: Record<string, unknown> };

class ProviderError extends Error {}

function targets(env: Env): Target[] {
  const t: Target[] = [];
  if (env.GROQ_API_KEY)
    t.push({ provider: "groq", url: "https://api.groq.com/openai/v1/chat/completions", token: env.GROQ_API_KEY, model: AI_SETTINGS.groqModel, extra: { include_reasoning: false } });
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    t.push({
      provider: "cloudflare",
      url: `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/ai/v1/chat/completions`,
      token: env.CLOUDFLARE_API_TOKEN, model: AI_SETTINGS.cloudflareModel, extra: {},
    });
  return t;
}

type ModelReply = { content: string; toolCalls: ToolCall[] };

async function callModel(t: Target, messages: WireMessage[], withTools: boolean, fetcher: typeof fetch): Promise<ModelReply> {
  let res: Response;
  try {
    res = await fetcher(t.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${t.token}` },
      body: JSON.stringify({
        model: t.model,
        messages,
        temperature: AI_SETTINGS.temperature,
        reasoning_effort: AI_SETTINGS.reasoningEffort,
        max_completion_tokens: AI_SETTINGS.maxOutputTokens,
        stream: false,
        ...(withTools ? { tools: TOOLS, tool_choice: "auto" } : {}),
        ...t.extra,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(AI_SETTINGS.timeoutMs),
    });
  } catch {
    throw new ProviderError("did not answer in time");
  }
  if (res.status === 429) throw new ProviderError("daily or per minute free limit reached");
  if (res.status === 401 || res.status === 403) throw new ProviderError("key was refused, check it in Vercel");
  if (res.status === 413) throw new ProviderError("request too large for the free plan");
  if (!res.ok) throw new ProviderError(`error ${res.status}`);
  const j = (await res.json().catch(() => null)) as
    | { choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; finish_reason?: string }[] }
    | null;
  const choice = j?.choices?.[0];
  const content = choice?.message?.content?.trim() ?? "";
  const toolCalls = (choice?.message?.tool_calls ?? []).filter((c) => c?.function?.name);
  if (!content && !toolCalls.length)
    throw new ProviderError(choice?.finish_reason === "length" ? "ran out of room before answering" : "sent an empty answer");
  return { content, toolCalls };
}

/** One model call, Groq first then the backup. A provider that failed is skipped for the rest of the question. */
async function callAny(ts: Target[], dead: Set<Provider>, messages: WireMessage[], withTools: boolean, fetcher: typeof fetch, problems: string[]) {
  for (const t of ts) {
    if (dead.has(t.provider)) continue;
    try {
      return { reply: await callModel(t, messages, withTools, fetcher), provider: t.provider };
    } catch (e) {
      dead.add(t.provider);
      problems.push(`${t.provider === "groq" ? "Groq" : "Cloudflare"} ${e instanceof ProviderError ? e.message : "failed"}`);
    }
  }
  if (!ts.some((t) => t.provider === "cloudflare")) problems.push("Cloudflare backup not set");
  return null;
}

function parseArgs(raw: string): unknown {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return null;
  }
}

/** Ask the agent. It may call tools for up to maxSteps model calls, then must answer in words. */
export async function runAgent(history: ChatMessage[], env: Env, runTool: ToolRunner, fetcher: typeof fetch = fetch): Promise<AgentReply> {
  const chat = trimHistory(history);
  const steps: AgentStep[] = [];
  if (!chat.length || chat[chat.length - 1].role !== "user") return { ok: false, error: "Type a question first.", steps };
  const ts = targets(env);
  if (!ts.length) return { ok: false, error: "No model key is set. Add GROQ_API_KEY in Vercel.", steps };

  const messages: WireMessage[] = [{ role: "system", content: SYSTEM_PROMPT }, ...chat];
  const providers: Provider[] = [];
  const dead = new Set<Provider>();
  const problems: string[] = [];

  for (let step = 0; step < AI_SETTINGS.maxSteps; step++) {
    const last = step === AI_SETTINGS.maxSteps - 1;
    const got = await callAny(ts, dead, messages, !last, fetcher, problems);
    if (!got) return { ok: false, error: `No answer right now. ${problems.join(". ")}.`, steps };
    providers.push(got.provider);
    const { content, toolCalls } = got.reply;
    if (!toolCalls.length || last) {
      if (!content) return { ok: false, error: "The agent stopped without an answer. Try asking again more simply.", steps };
      return { ok: true, text: content, providers, steps };
    }
    const calls = toolCalls.slice(0, 3);
    messages.push({ role: "assistant", content, tool_calls: calls });
    for (const call of calls) {
      const args = parseArgs(call.function.arguments);
      let forModel: string;
      if (args === null) {
        forModel = "Error: the tool arguments were not valid JSON.";
        steps.push({ tool: call.function.name, args: call.function.arguments, ok: false, error: "invalid arguments" });
      } else {
        try {
          const out = await runTool(call.function.name, args);
          forModel = out.forModel;
          steps.push({ tool: call.function.name, args, ok: true, result: out.forUser });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "tool failed";
          forModel = `Error: ${msg}`;
          steps.push({ tool: call.function.name, args, ok: false, error: msg });
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: forModel.slice(0, AI_SETTINGS.maxToolChars) });
    }
  }
  return { ok: false, error: "The agent used all its steps without an answer.", steps };
}
