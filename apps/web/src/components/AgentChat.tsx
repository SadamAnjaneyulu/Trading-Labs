"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { AgentStep, Provider } from "@/lib/ai";
import { STOPPED, UNFINISHED, type ChatListItem, type Msg, type OpenChat } from "@/lib/chatView";
import { providerName } from "@/lib/agentProviders";
import { TeachButton } from "./TeachButton";
import { FROM_RUNS } from "@/lib/answer";
import { CARD_TEXT, isCard, replacedBy, type Card } from "@/lib/card";
import { TestCard } from "./TestCard";
import { loadResults, Result } from "./LazyResult";
import { evidence, notChecked } from "@/lib/evidence";
import { lotWarning } from "@/lib/baseCosts";
import { openRequest } from "@/lib/runAccess";
import { followAnswer } from "@/lib/answerStream";
import { ErrorNote } from "./ui";
import { MAX_PAPER_CHARS, testRequest } from "@/lib/paperRequest";
import type { PaperReading } from "@/lib/researchPaper";
import { Markdown } from "./Markdown";
import { Icon } from "./Icon";

/**
 * The research chats, shared by the docked side panel and the full agent page. Every chat is saved on the server with
 * its answers, results and charts. Each one works on its own, so several ideas can be tested at the same time, and the
 * model only ever gets the chat that asked.
 */

export type { Msg };

/** An attached paper: its text, read in the browser, and what the user typed with it. */
export type Paper = { name: string; text: string; note: string };

type Live = { msgs: Msg[]; busy: boolean; opening: boolean; err: string | null; more: boolean;
  /** Set when reading it from the server gave up, with the question whose reply was lost, if any. Opening the chat tries again. */
  stale?: { sent?: string } | null };
const EMPTY: Live = { msgs: [], busy: false, opening: false, err: null, more: false };
/** Stands for the chat that has no question yet. */
const NEW = "new";
const FIRST_PAGE = 8;
const POLL_MS = 4000;
/** How often the answer being written is drawn. */
const PAINT_MS = 60;
const NOT_SENT = "The question did not reach the app. Check your connection and send it again.";

type Chat = Live & {
  /** The chat on screen, or null for a new one. */
  chatId: string | null;
  /** Asks in the chat on screen, or in a new one with fresh. Returns the chat's id, or null when nothing was sent. */
  send: (q: string, opts?: { fresh?: boolean; replace?: number; paper?: Paper; card?: string }) => string | null;
  /** Changes a test card by hand. Gives the card as the desk saved it, or what went wrong. */
  editCard: (card: string, edits: Record<string, string>) => Promise<Card | string>;
  /** Stops the answer the chat on screen is working on. */
  stop: () => Promise<void>;
  newChat: () => void;
  open: (id: string) => void;
  loadEarlier: () => Promise<void>;
  isBusy: (id: string | null) => boolean;
  /** Chats still working on an answer. */
  running: number;
  list: ChatListItem[] | null;
  listMore: boolean;
  listErr: string | null;
  unread: ReadonlySet<string>;
  /** Deletes a saved chat. False when the app could not be reached. */
  remove: (id: string) => Promise<boolean>;
  loadList: (q?: string, take?: number) => Promise<void>;
  draft: string;
  setDraft: (text: string) => void;
  setErr: (e: string | null) => void;
  dockOpen: boolean;
  setDockOpen: (open: boolean) => void;
  strategyIdea: string | null;
  setStrategyIdea: (idea: string | null) => void;
};

const Ctx = createContext<Chat | null>(null);
/** Same number as AI_SETTINGS.maxSteps, which lives with the server code. */
const AGENT_MAX_STEPS = 10;

/** Sent when the agent has changed a saved strategy, so an open editor does not save its old copy over it. */
export const STRATEGY_CHANGED = "tl:strategy-changed";

function announceChanges(steps?: AgentStep[]) {
  for (const s of steps ?? []) {
    const id = (s.args as { id?: unknown } | null)?.id;
    if (s.ok && s.tool === "save_strategy" && typeof id === "string") window.dispatchEvent(new CustomEvent(STRATEGY_CHANGED, { detail: id }));
  }
}

export const NEW_STRATEGY_PATH = "/app/strategies/new";

const PAGE_NAMES: Record<string, string> = {
  "/app": "desk status", "/app/pipeline": "pipeline", "/app/strategies": "strategy registry", "/app/lab": "metrics lab",
  "/app/validate": "validation tools", "/app/gates": "gates", "/app/funded": "funded lab", "/app/data": "market data",
  "/app/live": "live and paper", "/app/settings": "settings", "/app/assistant": "research agent",
  [NEW_STRATEGY_PATH]: "new strategy", "/app/markets": "live market",
  "/app/markets/chain": "option chain", "/app/markets/volatility": "volatility surface", "/app/markets/garch": "GARCH forecast", "/app/markets/montecarlo": "Monte Carlo", "/app/markets/book": "order book",
  "/app/runs": "test runs",
};

async function readChat(id: string, before?: number): Promise<OpenChat | "gone" | null> {
  try {
    const res = await fetch(`/api/chats/${id}${before ? `?before=${before}` : ""}`);
    if (res.status === 404) return "gone";
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

export function AgentChatProvider({ children }: { children: React.ReactNode }) {
  const [live, setLive] = useState<Record<string, Live>>({});
  const [chatId, setChatId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [list, setList] = useState<ChatListItem[] | null>(null);
  const [listMore, setListMore] = useState(false);
  const [listErr, setListErr] = useState<string | null>(null);
  const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
  const [dockOpen, setDockOpen] = useState(false);
  const [strategyIdea, setStrategyIdea] = useState<string | null>(null);
  const path = usePathname();
  const liveRef = useRef(live);
  const chatRef = useRef<string | null>(null);
  const asked = useRef({ q: "", take: FIRST_PAGE, n: 0 });
  const watching = useRef(new Set<string>());
  /** Counts the questions of each chat, so a late reply to a stopped or edited one is not shown over the new one. */
  const turns = useRef<Record<string, number>>({});
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  const put = useCallback((id: string, change: Partial<Live>) => {
    liveRef.current = { ...liveRef.current, [id]: { ...(liveRef.current[id] ?? EMPTY), ...change } };
    setLive(liveRef.current);
  }, []);
  const show = useCallback((id: string | null) => {
    chatRef.current = id;
    setChatId(id);
    if (id) setUnread((u) => (u.has(id) ? new Set([...u].filter((x) => x !== id)) : u));
  }, []);

  const loadList = useCallback(async (q = asked.current.q, take = asked.current.take) => {
    const n = asked.current.n + 1;
    asked.current = { q, take, n };
    try {
      const res = await fetch(`/api/chats?take=${take}&q=${encodeURIComponent(q)}`);
      const j = res.ok ? await res.json() : null;
      if (asked.current.n !== n) return;
      if (!Array.isArray(j?.chats)) return setListErr("Your chats could not be loaded.");
      setList(j.chats);
      setListMore(Boolean(j.more));
      setListErr(null);
    } catch {
      if (asked.current.n === n) setListErr("Your chats could not be loaded.");
    }
  }, []);

  /** Reads a saved chat, and follows it while the server is still working on it. `sent` is a question whose reply was lost. */
  const watch = useCallback(async (id: string, sent?: string) => {
    if (watching.current.has(id)) return;
    watching.current.add(id);
    let misses = 0, worked = Boolean(sent);
    while (!gone.current) {
      const c = await readChat(id);
      if (c === "gone" && !liveRef.current[id]) break;
      if (c && c !== "gone") {
        misses = 0;
        const lost = sent !== undefined && !c.busy && c.messages.findLast((m) => m.role === "user")?.content !== sent;
        put(id, { msgs: c.messages, busy: c.busy, opening: false, more: c.more, err: lost ? NOT_SENT : null, stale: null });
        if (lost) setDrafts((d) => ({ ...d, [id]: sent }));
        if (!c.busy) {
          const last = c.messages.at(-1);
          if (worked && last?.role === "assistant") announceChanges(last.steps);
          if (worked && chatRef.current !== id) setUnread((u) => new Set(u).add(id));
          break;
        }
        worked = true;
      } else if (c === "gone" || ++misses >= 5) {
        put(id, { busy: false, opening: false, stale: c === "gone" ? null : { sent }, err: c !== "gone" ? "Could not reach the app. Answers are saved as they arrive: open this chat again to see it." : sent ? NOT_SENT : "That chat was not found." });
        break;
      }
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
    watching.current.delete(id);
    if (!gone.current && asked.current.n) void loadList();
  }, [loadList, put]);

  /** The chat as the server holds it now. */
  const reread = useCallback(async (id: string, change: Partial<Live> = {}) => {
    const c = await readChat(id);
    if (!c || c === "gone") return put(id, { ...change, busy: false, stale: {} });
    put(id, { msgs: c.messages, busy: c.busy, more: c.more, err: null, stale: null, ...change });
    if (c.busy) void watch(id);
  }, [put, watch]);

  const stop = useCallback(async () => {
    const id = chatRef.current;
    if (!id) return;
    const turn = turns.current[id];
    // Pressed at once, the question may not have reached the server yet, so it is asked again for a moment.
    for (let tries = 0; tries < 6; tries++) {
      const stopped = await fetch(`/api/chats/${id}/stop`, { method: "POST" }).then(async (r) => (r.ok ? Boolean((await r.json()).stopped) : false), () => false);
      if (turns.current[id] !== turn || !liveRef.current[id]?.busy) return;
      if (stopped) return reread(id);
      await new Promise((r) => setTimeout(r, 700));
    }
    put(id, { err: "It could not be stopped. Press Stop again, or wait for the answer." });
  }, [put, reread]);

  const send = useCallback(
    (q: string, opts?: { fresh?: boolean; replace?: number; paper?: Paper; card?: string }) => {
      const question = q.trim();
      const now = opts?.fresh ? null : chatRef.current;
      if (!question || (now && (liveRef.current[now]?.busy || liveRef.current[now]?.opening))) return null;
      const id = now ?? crypto.randomUUID();
      const before = liveRef.current[id] ?? EMPTY;
      const replace = opts?.replace;
      const cut = replace === undefined ? -1 : before.msgs.findIndex((m) => m.id === replace);
      const next: Msg[] = [...(cut < 0 ? before.msgs : before.msgs.slice(0, cut)), { role: "user", content: question }];
      const turn = (turns.current[id] ?? 0) + 1;
      turns.current[id] = turn;
      put(id, { msgs: next, busy: true, err: null });
      if (!now) {
        show(id);
        setList((l) => l && [{ id, title: question.split("\n")[0].slice(0, 90), updatedAt: new Date().toISOString(), busy: true }, ...l]);
      }
      const page = PAGE_NAMES[path] ?? (path.startsWith("/app/strategies/") ? "strategy detail" : undefined);
      void (async () => {
        let res: Response;
        let j, status: number;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let written = { content: "", steps: [] as AgentStep[] };
        /** Shows what has arrived, unless the chat has moved on since (a new question, or Stop). */
        const draw = (content: string, steps: AgentStep[]) => {
          written = { content, steps };
          timer ??= setTimeout(() => {
            timer = undefined;
            if (turns.current[id] !== turn || !liveRef.current[id]?.busy) return;
            const sofar: Msg = { role: "assistant", content: written.content.trimStart(), steps: written.steps };
            put(id, { msgs: sofar.content || sofar.steps!.length ? [...next, sofar] : next });
          }, PAINT_MS);
        };
        try {
          res = await fetch("/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: id, question, page, replace, paper: opts?.paper, card: opts?.card, stream: true }) });
          status = res.status;
          if (res.headers.get("content-type")?.includes("ndjson")) ({ reply: j, status } = await followAnswer(res, draw));
          else j = await res.json();
        } catch {
          // The line dropped or the server stopped in the middle. The answer is saved there if it was finished.
          return void (turns.current[id] === turn && watch(id, question));
        } finally {
          clearTimeout(timer);
        }
        if (turns.current[id] !== turn) return;
        if (j?.error === STOPPED) return void reread(id);
        // The saved number of the question, which editing it needs.
        if (typeof j?.questionId === "number") next[next.length - 1] = { ...next[next.length - 1], id: j.questionId };
        announceChanges(j?.steps);
        const steps = j?.steps as AgentStep[] | undefined;
        const unsaved = j?.saved === false ? "This answer could not be saved in the chat, so copy what you need. Its test runs are still under Runs." : null;
        if (j?.ok) {
          put(id, { msgs: [...next, { role: "assistant", content: j.text, provider: (j.providers as Provider[] | undefined)?.at(-1), steps }], busy: false, err: unsaved });
        } else {
          const done = steps?.some((s) => s.ok);
          put(id, {
            msgs: done ? [...next, { role: "assistant", content: UNFINISHED, steps }] : next,
            busy: false, err: j?.error ?? `The assistant did not answer (error ${status}).`,
          });
        }
        if (chatRef.current !== id) setUnread((u) => new Set(u).add(id));
        if (asked.current.n) void loadList();
      })();
      return id;
    },
    [path, put, show, watch, reread, loadList],
  );

  const editCard = useCallback(async (card: string, edits: Record<string, string>): Promise<Card | string> => {
    const id = chatRef.current;
    if (!id) return "Open the chat again to change this card.";
    try {
      const res = await fetch("/api/assistant/card", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chatId: id, card, edits }) });
      const j = await res.json();
      if (!j?.ok) return j?.error ?? "That change was not saved. Try again.";
      const now = liveRef.current[id];
      if (now) put(id, { msgs: now.msgs.map((m) => (m.steps?.some((s) => isCard(s.result) && s.result.id === card) ? { ...m, steps: m.steps.map((s) => (isCard(s.result) && s.result.id === card ? { ...s, args: j.card.args, result: j.card } : s)) } : m)) });
      return j.card as Card;
    } catch {
      return "That change was not saved. Check your connection and try again.";
    }
  }, [put]);

  const newChat = useCallback(() => {
    setStrategyIdea(null);
    show(null);
  }, [show]);

  const remove = useCallback(async (id: string) => {
    const ok = await fetch(`/api/chats/${id}`, { method: "DELETE" }).then((r) => r.ok || r.status === 404, () => false);
    if (!ok) return false;
    // A reply still on its way for this chat is ignored.
    turns.current[id] = (turns.current[id] ?? 0) + 1;
    const { [id]: _gone, ...rest } = liveRef.current;
    liveRef.current = rest;
    setLive(rest);
    setList((l) => l && l.filter((c) => c.id !== id));
    setDrafts(({ [id]: _draft, ...d }) => d);
    if (chatRef.current === id) newChat();
    void loadList();
    return true;
  }, [loadList, newChat]);

  const open = useCallback((id: string) => {
    setStrategyIdea(null);
    show(id);
    const l = liveRef.current[id];
    if (l && (l.busy || l.opening || (l.msgs.length && !l.stale))) return;
    put(id, { opening: true, err: null });
    void watch(id, l?.stale?.sent);
  }, [put, show, watch]);

  const loadEarlier = useCallback(async () => {
    const id = chatRef.current;
    const first = id ? liveRef.current[id]?.msgs[0]?.id : undefined;
    if (!id || !first) return;
    const c = await readChat(id, first);
    if (c && c !== "gone") put(id, { msgs: [...c.messages, ...liveRef.current[id].msgs], more: c.more });
    else put(id, { err: "Earlier messages could not be loaded. Try again." });
  }, [put]);

  const setErr = useCallback((err: string | null) => put(chatRef.current ?? NEW, { err }), [put]);
  const setDraft = useCallback((text: string) => setDrafts((d) => ({ ...d, [chatRef.current ?? NEW]: text })), []);
  const isBusy = useCallback((id: string | null) => Boolean(id && live[id]?.busy), [live]);

  // A chat that was working when this page opened is not followed here, so its place in the list is read again.
  const elsewhere = list?.some((c) => c.busy && !live[c.id]) ?? false;
  useEffect(() => {
    if (!elsewhere) return;
    const t = setInterval(() => void loadList(), 10_000);
    return () => clearInterval(t);
  }, [elsewhere, loadList]);

  const key = chatId ?? NEW;
  const shown = useMemo(() => list?.map((c) => (live[c.id] ? { ...c, busy: live[c.id].busy } : c)) ?? null, [list, live]);
  const value: Chat = {
    ...(live[key] ?? EMPTY), chatId, send, editCard, stop, newChat, open, loadEarlier, isBusy, running: Object.values(live).filter((l) => l.busy).length,
    list: shown, listMore, listErr, unread, remove, loadList, draft: drafts[key] ?? "", setDraft, setErr, dockOpen, setDockOpen, strategyIdea, setStrategyIdea,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAgentChat(): Chat {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAgentChat needs AgentChatProvider");
  return c;
}

/** Says what stands behind an answer, from the steps that ran and not from the model's words. */
function Basis({ steps, text }: { steps?: AgentStep[]; text: string }) {
  const e = evidence(steps);
  if (text.includes(CARD_TEXT))
    return (
      <p className="mb-3 flex items-center gap-2 rounded-[7px] border border-caution/30 bg-caution-soft/70 px-3 py-2 text-[13.5px] font-medium text-caution">
        <span aria-hidden className="size-1.5 flex-none rounded-full bg-caution" />
        Waiting for you. Nothing has run.
      </p>
    );
  if (text.includes(FROM_RUNS))
    return (
      <p className="mb-3 flex items-center gap-2 rounded-[7px] border border-gain/30 bg-gain-soft/70 px-3 py-2 text-[13.5px] font-medium text-gain">
        <span aria-hidden className="size-1.5 flex-none rounded-full bg-gain" />
        Tested on your data. These numbers were written by the desk from the test itself.
      </p>
    );
  if (e.kind === "tested")
    return (
      <p className="mb-3 flex items-center gap-2 rounded-[7px] border border-line bg-desk px-3 py-2 text-[13.5px] text-dim">
        <span aria-hidden className="size-1.5 flex-none rounded-full bg-caution" />
        A test ran, but the text was written by the model and is not fully checked. Trust the tables and charts below over it.
      </p>
    );
  return (
    <p className="mb-3 flex items-center gap-2 rounded-[7px] border border-line bg-desk px-3 py-2 text-[13.5px] text-mute">
      <span aria-hidden className={`size-1.5 flex-none rounded-full ${e.kind === "queued" ? "animate-pulse bg-accent" : "bg-mute"}`} />
      {e.kind === "queued" ? "The test is queued and has not finished. There are no results yet." : "No test was run for this answer. Do not treat any result in it as tested."}
    </p>
  );
}

function LotWarning({ args }: { args: unknown }) {
  const a = args as { symbol?: unknown; execution?: unknown } | null;
  const text = lotWarning(a?.symbol, a?.execution);
  return text ? <p className="mt-2 text-[14.5px] text-loss">{text}</p> : null;
}

const STEP_NAMES: Record<string, string> = {
  list_market_data: "Read the market data list",
  list_instruments: "Read your instruments",
  test_idea: "Tested your idea",
  run_checks: "Ran the tests in order",
  run_backtest: "Ran a backtest grid",
  validate_strategy: "Validated in and out of sample",
  time_of_day_profile: "Ran a time profile study",
  check_strategy_code: "Checked the AI written code",
  get_example_code: "Read example strategy code",
  get_run_trades: "Listed one combination's trades and deeper stats",
  series_stats: "Ran random walk and mean reversion tests",
  compare_series: "Compared two instruments",
  order_book_study: "Ran an order book study",
  study_condition: "Measured what followed your condition",
  run_python_strategy: "Ran AI written code in a sandbox",
  score_trades: "Scored a trade list",
  list_templates: "Read the backtest templates",
  list_strategies: "Read your strategy list",
  get_strategy: "Read a saved strategy",
  save_strategy: "Saved a strategy",
  save_strategy_code: "Saved strategy code",
  read_strategy_code: "Read saved strategy code",
  edit_strategy_code: "Edited saved strategy code",
  list_research_runs: "Read your research ledger",
  get_research_run: "Read an earlier result",
  rerun_research_run: "Reran an earlier result",
  train_ml_model: "Trained and tested an ML model",
  start_bulk_backtest: "Started a bulk backtest",
  get_bulk_backtest: "Read a bulk backtest",
  estimate_run: "Estimated a run",
  submit_job: "Queued a run",
  get_job: "Read a queued run",
  cancel_job: "Cancelled a queued run",
  set_oos_lock: "Locked an out of sample window",
  list_paper_books: "Read your paper books",
  create_paper_book: "Created a paper book",
  paper_order: "Changed a paper order",
  get_gates: "Read your gates",
  set_gates: "Changed your gates",
  list_rule_sets: "Read your prop rule sets",
  run_funded_lab: "Ran a prop sim",
  read_paper: "Read your paper",
};

export const STARTERS = [
  "What market data is in the lake right now?",
  "Is there an intraday bias on BTCUSDT? Take the 5 minute return for every 5 minute slot over the past year.",
  "Test a 15 minute opening range breakout on NIFTY 5 minute bars, stop at the other side of the range, target 2 times the risk.",
];

/** The text of a paper, taken out in the browser so the file itself is never uploaded. */
async function paperText(file: File): Promise<string> {
  if (file.size > 20_000_000) throw new Error("That file is over 20 MB. Attach a smaller one.");
  let text: string;
  if (/\.pdf$/i.test(file.name)) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));
    text = (await extractText(pdf, { mergePages: false })).text.join("\n\n");
  } else text = await file.text();
  if (text.trim().length < 500) throw new Error("That file has almost no readable text. A scanned PDF is pictures of pages, which cannot be read yet.");
  return text.slice(0, MAX_PAPER_CHARS);
}

/** One button for each version the desk can run. Pressing it sends the rule in full as the user's message. */
function PaperTests({ result, busy, onTest }: { result: unknown; busy: boolean; onTest: (q: string) => void }) {
  const r = result as PaperReading | undefined;
  const can = r?.versions?.map((v, i) => ({ v, n: i + 1 })).filter((x) => x.v.testable) ?? [];
  if (!r || !can.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {can.map(({ v, n }) => (
        <button key={n} type="button" disabled={busy} onClick={() => onTest(testRequest(r.name, v))} className="btn btn-sm">
          Test {n}. {v.name}
        </button>
      ))}
    </div>
  );
}

/** The conversation and the message box. compact fits the side panel. */
export function ChatThread({ compact = false, ideaExample }: { compact?: boolean; ideaExample?: string }) {
  const { chatId, msgs, busy, opening, err, more, send, editCard, stop, newChat, loadEarlier, setErr, setStrategyIdea, setDockOpen, draft: text, setDraft: setText } = useAgentChat();
  const [copied, setCopied] = useState<number | null>(null);
  /** A paper picked but not yet sent. */
  const [paper, setPaper] = useState<{ name: string; text: string } | null>(null);
  const [reading, setReading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  /** The sent question being rewritten. */
  const [edit, setEdit] = useState<{ chat: string; id: number; text: string } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const latest = useRef<HTMLDivElement>(null);

  // Fetched as soon as a chat is on screen, so it is there before an answer needs it. A failure is shown by the answer itself.
  useEffect(() => { loadResults().catch(() => {}); }, []);

  useEffect(() => {
    if (!busy && msgs.at(-1)?.role === "assistant") latest.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    else if (msgs.length) end.current?.scrollIntoView?.({ block: "end", behavior: "smooth" });
  }, [chatId, msgs.length, busy]);

  const submit = (q: string) => {
    if (busy || opening || !q.trim()) return;
    setText("");
    send(q);
  };

  const runCard = (id: string) => {
    if (!busy && !opening) send("Run the test card.", { card: id });
  };

  const submitTyped = () => {
    if (!paper) return submit(text);
    if (busy || opening) return;
    const note = text.trim();
    setText("");
    setPaper(null);
    send(`Attached paper: ${paper.name}${note ? `\n${note}` : ""}`, { paper: { ...paper, note } });
  };

  const attach = async (picked: File | undefined) => {
    if (!picked) return;
    setReading(true);
    try {
      setPaper({ name: picked.name.slice(0, 200), text: await paperText(picked) });
    } catch (e) {
      setErr(e instanceof Error && e.message ? e.message : "That file could not be read.");
    } finally {
      setReading(false);
    }
  };

  const resend = () => {
    if (!edit || busy || opening || !edit.text.trim()) return;
    setEdit(null);
    send(edit.text, { replace: edit.id });
  };

  const chooseIdea = (idea: string) => {
    setStrategyIdea(idea);
    setDockOpen(false);
  };

  return (
    <div className={compact ? "flex min-h-0 flex-1 flex-col" : ""}>
      <div className={compact ? "min-h-0 flex-1 overflow-y-auto px-4 py-4" : ""}>
        {msgs.length === 0 && !opening && !err && !ideaExample && (
          <div className="mb-6">
            <p className="mb-3 text-[13.5px] font-medium text-mute">Describe an idea in plain words, or try one of these</p>
            <div className="flex flex-col gap-2">
              {STARTERS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => submit(s)}
                  disabled={busy}
                  className="group flex cursor-pointer items-center justify-between gap-3 rounded-[9px] border border-line bg-panel px-4 py-3 text-left text-[14.5px] leading-relaxed text-dim transition-[border-color,background-color,color,transform] duration-150 hover:border-accent/50 hover:bg-accent-soft/40 hover:text-text active:scale-[0.995] disabled:opacity-50"
                  style={{ boxShadow: "var(--shadow-control)" }}
                >
                  <span className="min-w-0">{s}</span>
                  <Icon name="arrowRight" size={14} className="flex-none text-mute transition-transform group-hover:translate-x-0.5 group-hover:text-accent" />
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-col gap-3.5">
          {more && (
            <button type="button" onClick={() => void loadEarlier()} className="btn btn-sm self-center">
              Show earlier messages
            </button>
          )}
          {msgs.map((m, i) => (
            <div
              key={i}
              ref={i === msgs.length - 1 ? latest : undefined}
              className={`min-w-0 rounded-[10px] border px-4 py-3.5 ${
                m.role === "user"
                  ? "ml-auto max-w-[88%] border-accent/25 bg-accent-soft/50"
                  : "border-line bg-panel"
              }`}
              style={{ boxShadow: m.role === "assistant" ? "var(--shadow-panel)" : undefined }}
            >
              <div className="mb-2 flex items-center justify-between gap-2 text-[12.5px] font-semibold text-mute">
                <span className="inline-flex items-center gap-1.5">
                  {m.role === "assistant" && (
                    <span className="grid size-5 place-items-center rounded-[5px] bg-accent-soft text-accent">
                      <Icon name="assistant" size={12} />
                    </span>
                  )}
                  <span className={m.role === "user" ? "text-accent" : "text-dim"}>
                    {m.role === "user" ? "You" : `Agent${m.provider ? `, answered by ${providerName(m.provider)}` : ""}`}
                  </span>
                </span>
              </div>
              {m.role === "assistant" && m.content && m.content !== STOPPED && <Basis steps={m.steps} text={m.content} />}
              {edit && edit.id === m.id && edit.chat === chatId ? (
                <div className="flex flex-col gap-2">
                  <textarea
                    autoFocus
                    value={edit.text}
                    onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) resend();
                      if (e.key === "Escape") setEdit(null);
                    }}
                    rows={4}
                    aria-label="Edit your message"
                    className="input bg-panel"
                  />
                  <p className="hint">Sending replaces this message and everything below it. Tests already run stay under Runs and still count.</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={resend} disabled={busy || !edit.text.trim()} className="btn-primary btn-sm">Send again</button>
                    <button type="button" onClick={() => setEdit(null)} className="btn btn-sm">Cancel</button>
                  </div>
                </div>
              ) : m.role === "assistant" ? (
                <Markdown text={m.content} />
              ) : (
                <div className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-text">{m.content}</div>
              )}
              {m.error && <div className="mt-2.5"><ErrorNote>{m.error}</ErrorNote></div>}
              {m.steps?.map((st, k) => !st.ok && st.say && m.steps!.slice(k + 1).some((x) => x.ok && x.tool === st.tool) ? null : (
                <div key={k} className="mt-3 min-w-0 border-t border-line-soft pt-3">
                  <p className={`flex items-center gap-2 text-[13px] font-medium ${st.ok || st.say ? "text-dim" : "text-loss"}`}>
                    <span
                      aria-hidden
                      className={`size-1.5 flex-none rounded-full ${st.ok ? "bg-gain" : st.say ? "bg-caution" : "bg-loss"}`}
                    />
                    <span className="min-w-0">
                      {!st.ok && st.say && st.tool === "test_idea" ? "Your idea" : isCard(st.result) ? "Test card" : (STEP_NAMES[st.tool] ?? st.tool)}
                      {st.ok ? "" : `: ${st.say ?? st.error}`}
                    </span>
                  </p>
                  {st.closed && !msgs.slice(i + 1).some((x) => x.role === "user" && x.content.includes(st.closed!.id)) && (
                    <button type="button" disabled={busy} onClick={() => submit(openRequest(st.closed!))} className="btn btn-sm mt-2">
                      Open &quot;{st.closed.label}&quot; in this chat
                    </button>
                  )}
                  {st.ok && !isCard(st.result) && <LotWarning args={st.args} />}
                  {(st as { cut?: boolean }).cut && <p className="hint mt-1">This result is too large to keep in the chat.{st.runId ? " The stored run has it." : ""}</p>}
                  {st.ok && isCard(st.result) && replacedBy(st.result, msgs.slice(i + 1).flatMap((x) => (x.steps ?? []).map((s) => s.result))) ? <p className="hint mt-1">Replaced by the newer card for {String(st.result.args.symbol)} below.</p>
                    : st.ok && isCard(st.result) ? <TestCard card={st.result} busy={busy} onRun={() => runCard((st.result as Card).id)} onSave={(edits) => editCard((st.result as Card).id, edits)} /> : st.ok && st.tool === "read_paper" ? <PaperTests result={st.result} busy={busy} onTest={submit} /> : st.ok ? <Result tool={st.tool} result={st.result} runId={st.runId} /> : null}
                  {st.ok && notChecked(st.tool, st.result) && <p className="hint mt-1.5">{notChecked(st.tool, st.result)}</p>}
                  {st.ok && st.runId && (
                    <Link href={`/app/runs/${st.runId}`} onNavigate={() => setDockOpen(false)} className="btn btn-sm mt-2">
                      Open stored run {st.runId}
                      <Icon name="arrowRight" size={13} />
                    </Link>
                  )}
                </div>
              ))}
              <div className="mt-3 flex flex-wrap items-center gap-1 border-t border-line-soft pt-2 empty:hidden">
                {m.role === "user" && m.id !== undefined && !m.content.startsWith("Attached paper:") && chatId && !busy && !opening && edit?.id !== m.id && (
                  <button type="button" onClick={() => setEdit({ chat: chatId, id: m.id!, text: m.content })} className="btn-ghost btn-sm !h-7 !px-2 !text-[13px]">
                    Edit
                  </button>
                )}
                {m.role === "user" && !(edit && edit.id === m.id) && (ideaExample ? (
                  <button type="button" onClick={() => chooseIdea(m.content)} className="btn-ghost btn-sm !h-7 !px-2 !text-[13px]">
                    Save as strategy
                  </button>
                ) : (
                  <Link href={NEW_STRATEGY_PATH} onNavigate={() => chooseIdea(m.content)} className="btn-ghost btn-sm !h-7 !px-2 !text-[13px]">
                    Save as strategy
                  </Link>
                ))}
                {m.role === "assistant" && !(busy && i === msgs.length - 1) && msgs[i - 1]?.role === "user" && <TeachButton asked={msgs[i - 1].content} />}
                {m.role === "assistant" && m.content && m.content !== STOPPED && !(busy && i === msgs.length - 1) && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(m.content);
                        setCopied(i);
                        setTimeout(() => setCopied((c) => (c === i ? null : c)), 2000);
                      } catch {
                        setErr("Your browser blocked copying. Select the text and copy it instead.");
                      }
                    }}
                    className="btn-ghost btn-sm !h-7 !px-2 !text-[13px]"
                  >
                    <Icon name={copied === i ? "check" : "copy"} size={13} />
                    {copied === i ? "Copied" : "Copy answer"}
                  </button>
                )}
              </div>
            </div>
          ))}
          {!busy && !opening && !err && msgs.at(-1)?.role === "user" && <ErrorNote>No answer arrived for this question. Send it again.</ErrorNote>}
          {opening && (
            <p role="status" className="flex items-center gap-2 rounded-[8px] border border-line bg-desk/60 px-3.5 py-2.5 text-[14px] text-mute">
              <span aria-hidden className="size-2 animate-pulse rounded-full bg-accent" />
              Opening this chat
            </p>
          )}
          {busy && (
            <p role="status" className="flex items-start gap-2.5 rounded-[9px] border border-accent/25 bg-accent-soft/45 px-3.5 py-2.5 text-[13.5px] leading-relaxed text-dim">
              <span aria-hidden className="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-accent" />
              <span>Working on it. A test can take a few minutes: the free model allows a limited amount of text each minute, so the agent sometimes waits. You can start another chat or leave this page, and the answer is saved here.</span>
            </p>
          )}
          {err && <ErrorNote>{err}</ErrorNote>}
          <div ref={end} />
        </div>
      </div>
      <form
        className={`flex flex-col gap-2.5 ${
          compact
            ? "border-t border-line bg-desk/70 px-4 py-3"
            : "mt-5 rounded-[10px] border border-line-strong/80 bg-panel p-3.5"
        }`}
        style={compact ? undefined : { boxShadow: "var(--shadow-panel)" }}
        onSubmit={(e) => {
          e.preventDefault();
          submitTyped();
        }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submitTyped();
          }}
          rows={compact ? 3 : ideaExample ? 6 : 4}
          aria-label="Message to the research agent"
          placeholder={ideaExample ? "Ask how a market behaves, or give a strategy: instrument, bar size, entry and exit. The agent asks if something is missing, and works out the split and the costs." : "Ask how a market behaves, or give a strategy: instrument, bar size, entry, exit"}
          className="input resize-y bg-desk/40"
        />
        <div className="flex flex-wrap items-center gap-2">
          {busy ? (
            <button key="stop" type="button" onClick={() => void stop()} className="btn-primary">
              <Icon name="stop" size={14} />
              Stop
            </button>
          ) : (
            <button key="send" type="submit" disabled={opening || (!text.trim() && !paper)} className="btn-primary">
              <Icon name="send" size={14} />
              {ideaExample ? "Ask the agent" : "Send"}
            </button>
          )}
          <input ref={file} type="file" accept=".pdf,.txt,.md" hidden onChange={(e) => { void attach(e.target.files?.[0]); e.target.value = ""; }} />
          {paper ? (
            <span className="flex min-w-0 items-center gap-2 rounded-[7px] border border-line bg-raise px-2.5 py-1 text-[13.5px] text-text">
              <Icon name="paperclip" size={13} className="flex-none text-accent" />
              <span className="truncate">{paper.name}</span>
              <button type="button" onClick={() => setPaper(null)} className="btn-ghost btn-sm !h-6 !px-1.5 !text-[12.5px]">Remove</button>
            </span>
          ) : (
            <button type="button" onClick={() => file.current?.click()} disabled={reading || busy} className="btn btn-sm">
              <Icon name="paperclip" size={14} />
              {reading ? "Reading" : "Attach paper"}
            </button>
          )}
          {ideaExample && !text && (
            <button type="button" onClick={() => setText(ideaExample)} className="btn btn-sm">
              Load example
            </button>
          )}
          {ideaExample && chatId && (
            <button type="button" onClick={newChat} className="btn btn-sm">
              New chat
            </button>
          )}
          {!compact && (
            <span className="ml-auto hidden items-center gap-1.5 text-[12.5px] text-mute sm:inline-flex">
              <kbd className="kbd">⌘↵</kbd> to send
            </span>
          )}
        </div>
        {!compact && (
          <p className="hint text-[12.5px]">
            Every chat is saved. A new chat starts fresh: the model sees nothing from your other chats. One question can use up to {AGENT_MAX_STEPS} of the free daily requests.
          </p>
        )}
      </form>
    </div>
  );
}
