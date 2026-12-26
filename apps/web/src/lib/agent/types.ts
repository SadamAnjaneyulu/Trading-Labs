/** The shapes the desk agent and its callers share. Pure. */
import type { Provider } from "../agentProviders";

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type { Provider } from "../agentProviders";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string };
  /** Gemini signs its tool calls here and wants the signature back. */
  extra_content?: unknown };

/** A page that follows the answer as it is made. `reset` takes back the words sent since the last one: they were not the answer. */
export type AgentLive = { text: (delta: string) => void; reset: () => void; step: (step: AgentStep) => void };
export type Words = Pick<AgentLive, "text" | "reset">;

/** What a tool gives back: `forModel` goes into the conversation (kept small), `forUser` is shown in the page. */
export type ToolOutput = { forModel: string; forUser?: unknown; runId?: string;
  /** Further cards of the same request, one for each other instrument. */
  more?: ToolOutput[];
  /** A result in the tool's own words, shown to the user where the page draws none. Never sent to a model. */
  read?: string };
export type ToolRunner = (name: string, args: unknown) => Promise<ToolOutput>;

export type AgentStep = { tool: string; args: unknown; ok: boolean; result?: unknown; error?: string; runId?: string;
  /** A result in the tool's own words, for the desk's answer. */
  read?: string;
  /** Shown in place of the error, when the error is wording meant for the model. */
  say?: string;
  /** The earlier result this call was not allowed to read. The user can open it with a button. */
  closed?: { id: string; label: string } };
export type AgentReply =
  | { ok: true; text: string; providers: Provider[]; steps: AgentStep[] }
  | { ok: false; error: string; steps: AgentStep[] };

export type Env = { GROQ_API_KEY?: string; GEMINI_API_KEY?: string; CLOUDFLARE_ACCOUNT_ID?: string; CLOUDFLARE_API_TOKEN?: string; SAMBANOVA_API_KEY?: string; OPENROUTER_API_KEY?: string };
