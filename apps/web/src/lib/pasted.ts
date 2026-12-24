/**
 * A user often pastes the agent's own reply back to ask about it. Its words are the model's, not the user's: read
 * as theirs, they once carried made up costs and dates into a test. Pure.
 */
type Message = { role: string; content: string };

const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const HEAD = 90;

/** The user's messages, oldest first, without the ones that repeat an earlier answer. */
export function ownMessages(messages: Message[]): string[] {
  const answers: string[] = [];
  const out: string[] = [];
  for (const m of messages) {
    if (m.role !== "user") answers.push(flat(m.content));
    else if (!isPaste(m.content, answers)) out.push(m.content);
  }
  return out;
}

function isPaste(content: string, answers: string[]): boolean {
  if (content.length < 200) return false;
  const head = flat(content).slice(0, HEAD);
  return /^\s*(understood:|#{1,3}\s*result\b)/i.test(content) || (head.length === HEAD && answers.some((a) => a.includes(head)));
}
