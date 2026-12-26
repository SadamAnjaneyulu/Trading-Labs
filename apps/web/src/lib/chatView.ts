import type { AgentStep, Provider } from "@/lib/agent/types";

/** Shapes of a saved chat, shared by the server that stores it and the page that shows it. Pure. */
export type Msg = { id?: number; role: "user" | "assistant"; content: string; provider?: Provider; steps?: AgentStep[]; error?: string };
export type ChatListItem = { id: string; title: string; updatedAt: string; busy: boolean };
export type OpenChat = { id: string; title: string; busy: boolean; more: boolean; messages: Msg[] };

export const STOPPED = "Stopped at your request.";
export const UNFINISHED = "Completed research steps are shown below. The model was unavailable to summarize them.";

/** A Vercel function may answer with 4.5 MB, so one message and one page stay well under it. */
const MESSAGE_CHARS = 1_000_000;
const PAGE_CHARS = 3_500_000;

/** The steps of one answer, small enough to store. The largest results go first; the run page still has them. */
export function fitSteps(steps: AgentStep[], max = MESSAGE_CHARS): (AgentStep & { cut?: boolean })[] {
  const out: (AgentStep & { cut?: boolean })[] = [...steps];
  const size = out.map((s) => JSON.stringify(s).length);
  while (size.reduce((a, b) => a + b, 0) > max) {
    const i = size.indexOf(Math.max(...size));
    if (out[i].cut) break;
    const { result: _result, args, ...rest } = out[i];
    out[i] = { ...rest, args: JSON.stringify(args ?? null).length > 20_000 ? {} : args, cut: true };
    size[i] = JSON.stringify(out[i]).length;
  }
  return out;
}

/** Newest first in, oldest first out: as many messages as fit one response, and always at least one. */
export function pickPage<T>(newestFirst: T[], count: number, maxChars = PAGE_CHARS): { page: T[]; more: boolean } {
  let used = 0, n = 0;
  for (const r of newestFirst.slice(0, count)) {
    used += JSON.stringify(r).length;
    if (n && used > maxChars) break;
    n++;
  }
  return { page: newestFirst.slice(0, n).reverse(), more: newestFirst.length > n };
}
