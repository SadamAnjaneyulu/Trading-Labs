/**
 * Keeps one model request inside the free plan's per minute token allowance. A request above the
 * allowance is refused outright, however often it is retried, so the size is checked before sending. Pure.
 */

/** A cautious count: letter runs in sixes, digits in threes, symbols in pairs. It reads high rather than low. */
export function estimateTokens(text: string): number {
  return text.match(/[A-Za-z]{1,6}|\d{1,3}|[^\sA-Za-z0-9]{1,2}/g)?.length ?? 0;
}

type Call = { id: string; type: "function"; function: { name: string; arguments: string } };
export type WireMessage =
  | { role: "system" | "user"; content: string; /** A picture as a data URL, sent beside the text where the model can see. */ image?: string }
  | { role: "assistant"; content: string; tool_calls?: Call[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** About what one picture costs in Gemini's count. */
export const IMAGE_TOKENS = 300;

const size = (m: WireMessage) =>
  6 + estimateTokens(m.content) + ("image" in m && m.image ? IMAGE_TOKENS : 0) + ("tool_calls" in m && m.tool_calls ? m.tool_calls.reduce((n, c) => n + 6 + estimateTokens(c.function.name + c.function.arguments), 0) : 0);
export const messagesTokens = (ms: WireMessage[]) => ms.reduce((n, m) => n + size(m), 0);

const CUT = "\n[Cut to fit the model's limit. The page shows the full result.]";
const clip = (text: string, chars: number) => (text.length <= chars ? text : text.slice(0, Math.max(0, chars - CUT.length)) + CUT);

/** Old code is dropped from earlier tool calls. The arguments must stay valid JSON for the provider. */
function dropCode(m: WireMessage): WireMessage {
  if (m.role !== "assistant" || !m.tool_calls) return m;
  return {
    ...m,
    tool_calls: m.tool_calls.map((c) => {
      try {
        const a = JSON.parse(c.function.arguments) as Record<string, unknown>;
        if (typeof a.code !== "string" || a.code.length < 200) return c;
        return { ...c, function: { ...c.function, arguments: JSON.stringify({ ...a, code: "[left out here to save room]" }) } };
      } catch {
        return { ...c, function: { ...c.function, arguments: "{}" } };
      }
    }),
  };
}

/**
 * Shrinks a conversation to `budget` tokens, least useful parts first: older tool results, code in
 * older calls, older chat turns, then the newest tool results, and last the question itself.
 * System messages are never cut, and a tool result never loses the call it answers.
 */
export function fitMessages(messages: WireMessage[], budget: number): WireMessage[] {
  let out = [...messages];
  const over = () => messagesTokens(out) > budget;
  if (!over()) return out;
  // The app's own reminders are not the question.
  const asked = (m: WireMessage) => m.role === "user" && !m.content.startsWith("[App note");
  const question = out.findLastIndex(asked);
  const lastCall = out.findLastIndex((m) => m.role === "assistant" && "tool_calls" in m && !!m.tool_calls);
  for (const chars of [1500, 500]) {
    out = out.map((m, i) => (m.role === "tool" && i < lastCall ? { ...m, content: clip(m.content, chars) } : m));
    if (!over()) return out;
  }
  out = out.map((m, i) => (i < lastCall ? dropCode(m) : m));
  const tools = (chars: number) => { out = out.map((m) => (m.role === "tool" ? { ...m, content: clip(m.content, chars) } : m)); };
  // Turns before the question, oldest first, of one role at a time.
  const after = messages.length - question;
  const drop = (role: "assistant" | "user") => {
    const turn = () => out.findIndex((m, i) => m.role === role && i < out.length - after);
    for (let i = turn(); over() && i >= 0; i = turn()) out.splice(i, 1);
  };
  // What a tool sent back can be read again. What the user asked cannot, so their words go last.
  if (over()) tools(1500);
  drop("assistant");
  for (const chars of [700, 300]) if (over()) tools(chars);
  drop("user");
  for (const chars of [3000, 1500, 700, 300]) {
    if (!over()) return out;
    tools(chars);
  }
  if (over()) out = out.map(dropCode);
  for (const chars of [6000, 3000, 1500]) {
    if (!over()) return out;
    out = out.map((m) => (m.role === "user" ? { ...m, content: clip(m.content, chars) } : m));
  }
  return out;
}
