/**
 * A user often pastes the agent's own reply back to ask about it. Its words are the model's, not the user's: read
 * as theirs, they once carried made up costs and dates into a test. Pure.
 */
import { plainWords, setupsNamed } from "./research/setups";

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

const PICK = /^\s*(?:option\s+)?([a-d])(?=[\s.),]*(?:$|and\b|with\b))/i;

/** The user's messages as `ownMessages` gives them, each bare "A" followed by the text of the option it picks. */
export function ownWords(messages: Message[]): string[] {
  return ownMessages(messages.map((m, i) => {
    const letter = m.role === "user" ? PICK.exec(m.content)?.[1] : undefined;
    const asked = letter && messages[i - 1]?.role === "assistant" ? plainWords(messages[i - 1].content) : "";
    const option = letter && new RegExp(`(?:^|\\s)\\(?${letter}[).:]\\s+(.+?)(?=\\s+\\(?[A-D][).:]\\s|\\n|$)`, "is").exec(asked)?.[1];
    return option ? { ...m, content: `${m.content}\n${option.replace(/\(?\brecommended\b\)?/gi, "").trim()}` } : m;
  }));
}

/** Costs, dates and results in an old answer are the model's: only the rule itself is read from a paste. */
const NOT_THE_RULE = /\b(costs?|fees?|slippage|capital|contracts?|lots?|commission|brokerage|charges|sharpe|win rate|profit factor|drawdown|returns?|results?|(?:data|test) period|execution|tries|held back|holds back)\b|\b(?:19|20)\d\d\b/i;

/** The rule in the latest pasted answer, for a chat whose own words name none. It is shown as theirs to check. */
export function pastedRule(messages: Message[]): string {
  if (setupsNamed(plainWords(ownWords(messages).join("\n"))).length) return "";
  const answers: string[] = [];
  let rule = "";
  for (const m of messages) {
    if (m.role !== "user") answers.push(flat(m.content));
    else if (isPaste(m.content, answers)) {
      const text = plainWords(m.content.replace(/```[\s\S]*?(```|$)/g, "\n")).split(/\n|(?<=[.;])\s+/).filter((l) => !/^\s*\|/.test(l) && !NOT_THE_RULE.test(l)).join("\n");
      if (setupsNamed(text).length) rule = text;
    }
  }
  return rule;
}

function isPaste(content: string, answers: string[]): boolean {
  if (content.length < 200) return false;
  const head = flat(content).slice(0, HEAD);
  return /^\s*(understood:|#{1,3}\s*result\b)/i.test(content) || (head.length === HEAD && answers.some((a) => a.includes(head)));
}
