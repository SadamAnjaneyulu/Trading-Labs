import { ownWords, pastedRule } from "./pasted";
/**
 * Which earlier results a chat may open. Every chat starts fresh, so a model cannot read what another chat found and
 * shape the next idea with it. A run is open when this chat made it, or when the user wrote its id here. Pure.
 */
export type ChatAccess = {
  /** Runs and jobs this chat made. */
  ids: Set<string>;
  /** Everything the user wrote that the model can still see. */
  said: string;
  /** What the user wrote since the last test, which is about the idea in hand. */
  asked: string;
  /** The rule in an earlier answer the user pasted, when their own words give none. */
  pasted: string;
  /** The newest message. */
  latest: string;
};

type Row = { role: string; content: string; note: string; tested?: boolean };

/** From the messages the model still gets. The ids come from the notes the app writes, never from the model's words. */
export function chatAccess(rows: Row[]): ChatAccess {
  const notes = rows.filter((r) => r.role === "assistant").map((r) => r.note).join("\n");
  const at = rows.findLastIndex((r) => r.tested) + 1;
  const mine = [...rows.slice(0, at).filter((r) => r.role !== "user"), ...rows.slice(at)];
  return {
    ids: new Set([...notes.matchAll(/ \((?:run|job) id ([\w-]+)\)\]?$/gm)].map((m) => m[1])),
    said: rows.filter((r) => r.role === "user").map((r) => r.content).join("\n"),
    asked: ownWords(mine).join("\n"),
    pasted: pastedRule(mine),
    latest: rows.findLast((r) => r.role === "user")?.content ?? "",
  };
}

const READS_ONE = new Set(["get_research_run", "get_run_trades", "rerun_research_run", "run_checks", "get_bulk_backtest", "get_job", "get_option_idea"]);

/** The stored runs and jobs a tool call would read, a queued call included. */
export function readsRuns(name: string, args: unknown): string[] {
  const a = (args ?? {}) as Record<string, unknown>;
  if (name === "submit_job") return typeof a.tool === "string" ? readsRuns(a.tool, a.args) : [];
  return [READS_ONE.has(name) ? a.id : undefined, a.check_id].filter((x): x is string => typeof x === "string" && x !== "");
}

const inWords = (text: string, part: string) =>
  part.trim() !== "" && new RegExp(`(?<![\\p{L}\\p{N}_-])${part.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`, "iu").test(text);

export const mayOpen = (access: ChatAccess, id: string) => access.ids.has(id) || inWords(access.said, id);
export const named = (access: ChatAccess, name: string) => inWords(access.said, name);

/** Shown to the user and given to the model. */
export const CLOSED = "This result is from another chat, and every chat starts fresh, so nothing was read. It opens here only with the button under this line.";
/** What the button sends. The id in it is the user's permission. */
export const openRequest = (run: { id: string; label: string }) => `Open the earlier result ${run.id} (${run.label}) in this chat.`;
