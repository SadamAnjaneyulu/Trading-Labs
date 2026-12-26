/**
 * The desk agent. Every question goes through the same five stages:
 *
 * 1. Route: answers the desk gives without a model (desk.ts), else the skills the words ask for (skills.ts).
 * 2. Spec: the model drafts the rule as a test card through test_idea. Code fills it from the user's words, says
 *    where each part came from and lists what the test cannot hold (draft.ts, card.ts).
 * 3. Act: the research tools run. The model never sees a result (agentTools.ts, blind.ts).
 * 4. Verify: each reply is checked before it stands (gates.ts), and a drafted card is read again by a second model
 *    that sees only the user's words (review.ts, wired in by the route).
 * 5. Report: once a tool has a result, the desk writes the answer from it, not the model (answer.ts).
 *
 * The model is called at most AI_SETTINGS.maxSteps times per question, on free providers only.
 */
import { PROVIDER_NAMES } from "../agentProviders";
import { cleanArgs } from "../agentArgs";
import { testedNew } from "../agentHistory";
import { deskAnswer, guard, looksLikeResult, refused } from "../answer";
import { CARD_TEXT, isCard } from "../card";
import { STOPPED } from "../chatView";
import { draftSent } from "../draft";
import { evidence } from "../evidence";
import type { Meter } from "../meter";
import { ownWords, pastedRule } from "../pasted";
import { plainError } from "../plainError";
import { plainWords, wantsAllStocks } from "../research/setups";
import { SCOPE_REPLY } from "../agentScope";
import { cardFromWords, deskRoute, keep } from "./desk";
import { holdsBack, MODELS_DOWN, FROM_WORDS, NOTHING_RAN, reminderFor, TEST_WORDS, verify } from "./gates";
import { earlierNote, settledFacts, trimHistory } from "./memory";
import { opening } from "./prompt";
import { callAny, freshHealth, isGemini, metered, NO_KEY, parseArgs, pause, prepare, ProviderError, targets, timeoutFor } from "./providers";
import { AI_SETTINGS } from "./settings";
import { AGENT_TOOLS, fittingSkills, loadSkill, offeredTools, skillOf, startingSkills, useLoaded, guidesFor } from "./skills";
import type { AgentLive, AgentReply, AgentStep, ChatMessage, Env, Provider, ToolRunner, Words } from "./types";

/** A first code check and two fixes. */
export const MAX_CODE_CHECKS = 3;

/** Steps that decide nothing: the model looks something up and then goes on. */
const LOOK_UPS = new Set(["use_skill", "list_market_data", "list_instruments"]);

export type Decision = { content: string; calls: { name: string; args: unknown }[] };

/** What use_skill sends back: the tools, and the guide that goes with them. */
function skillLoaded(loaded: Parameters<typeof loadSkill>[0], args: unknown): string {
  const said = loadSkill(loaded, args);
  const guide = guidesFor(loaded.slice(-1));
  return said.startsWith("Loaded") && guide ? `${said} ${guide}` : said;
}

/** Ask the agent. It may call tools for up to maxSteps model calls, then must answer in words. */
export async function runAgent(history: ChatMessage[], env: Env, runTool: ToolRunner, fetcher: typeof fetch = fetch, page?: string, wait: typeof pause = pause,
  /** True once the user pressed Stop: nothing more is asked of the model and no further tool starts. */
  stopped: () => Promise<boolean> = async () => false,
  /** Follows the answer while it is made. Without it the models are asked for whole replies. */
  live?: AgentLive,
  /** Counts and records model calls. */
  meter?: Meter,
  /** Corrections the user typed before, that fit this request. */
  lessons: string[] = []): Promise<AgentReply> {
  const chat = trimHistory(history);
  const steps: AgentStep[] = [];
  const record = (s: AgentStep) => { steps.push(s); live?.step(s); };
  if (!chat.length || chat[chat.length - 1].role !== "user") return { ok: false, error: "Type a question first.", steps };

  // 1. Route: what the desk answers alone.
  const route = await deskRoute(history, chat, runTool, record, steps, stopped);
  if ("reply" in route) return route.reply;
  const { said, newest, waitingCard, wholeRule, goOn } = route.routed;

  const ts = targets(env);
  if (!ts.length) return { ok: false, error: NO_KEY, steps };

  // 1. Route, model side: the skills to start with.
  const loaded = startingSkills(chat.findLast((m) => m.role === "assistant")?.content ?? "", chat[chat.length - 1].content);
  let checked = chat.some((m) => m.role === "assistant" && m.content.includes("check_strategy_code"));
  const now = new Date();
  const messages = opening(chat, now, page, lessons, undefined, fittingSkills(loaded, checked), earlierNote(history, chat), settledFacts(history));
  const providers: Provider[] = [];
  /** What the tools sent back, to check the model's numbers against. */
  const outputs: string[] = [];
  const health = freshHealth();
  const deadline = now.getTime() + AI_SETTINGS.questionBudgetMs;

  // A queued job only starts once this answer has been sent, so waiting for it here would never end.
  let waiting = false;
  const state = { nudged: false, rescoped: false, reminded: false };
  const reminder = reminderFor(history);
  const halted = (): AgentReply => ({ ok: false, error: STOPPED, steps });
  const asked = chat[chat.length - 1].content;
  const everyStock = wantsAllStocks(asked);

  for (let step = 0; step < AI_SETTINGS.maxSteps; step++) {
    if (await stopped()) return halted();
    const last = waiting || step === AI_SETTINGS.maxSteps - 1 || deadline - Date.now() < AI_SETTINGS.wrapUpMs;
    const tools = last ? null : offeredTools(loaded, checked);
    // A reply that a note may replace is not shown until it is known to stand.
    const mayNudge = !last && !state.nudged && !steps.length && reminder !== null;
    // After a tool has given numbers the model's words are checked whole before any of them are shown.
    // Once a result is in, the desk writes the answer, so nothing more the model says is shown.
    const words = live && !mayNudge && evidence(steps).kind !== "tested" && !deskAnswer(steps) ? gate(live) : undefined;
    const got = await callAny(ts, health, messages, tools, fetcher, deadline, wait, words, meter);
    // 5. Report: a result already in hand is shown whatever the model does next: its words would be dropped anyway.
    const done = deskAnswer(steps);
    if (done && (!got || !got.reply.toolCalls.length)) return { ok: true, text: done, providers: got ? [...providers, got.provider] : providers, steps };
    if (!got) {
      if (!steps.some((s) => s.ok) && !everyStock && (TEST_WORDS.test(newest) || wholeRule && goOn || waitingCard)) {
        const card = await cardFromWords(MODELS_DOWN, runTool, record, steps);
        if (card) return card;
      }
      const status = health.problems.size
        ? [...health.problems].map(([p, m]) => `${PROVIDER_NAMES[p]} ${m}`).join(". ") + "."
        : "The model time budget ran out.";
      const next = env.GROQ_API_KEY && ts.every((t) => t.provider.startsWith("groq"))
        ? " Wait a minute and retry. To raise the limit, add GEMINI_API_KEY to the Vercel web project and redeploy."
        : " Retry in a few minutes.";
      return { ok: false, error: status + next, steps };
    }
    providers.push(got.provider);
    const { content, toolCalls } = got.reply;

    // 4. Verify the reply before anything in it stands.
    const verdict = verify({ content, calls: toolCalls.length }, history, { ...state, last, anyStep: steps.length > 0, testedNew: testedNew(steps), queued: steps.some((s) => s.ok && s.tool === "submit_job") },
      { reminder, everyStock, scope: SCOPE_REPLY, nothingRan: NOTHING_RAN, mayNudge });
    if (verdict.do === "say") {
      words?.reset();
      return { ok: true, text: verdict.text, providers, steps };
    }
    if (verdict.do === "nudge") {
      words?.reset();
      state[verdict.mark] = true;
      messages.push({ role: "assistant", content }, { role: "user", content: verdict.note });
      continue;
    }
    if (verdict.do === "card") {
      const card = await cardFromWords(FROM_WORDS, runTool, record, steps);
      if (card) return card;
    }
    if (verdict.do !== "act") {
      if (!content) return { ok: false, error: "The agent stopped without an answer. Try asking again more simply.", steps };
      return { ok: true, text: guard(content, steps, outputs, said), providers, steps };
    }

    // 3. Act.
    words?.reset(); // What came with a tool call is not the answer.
    const calls = toolCalls.slice(0, 3);
    messages.push({ role: "assistant", content, tool_calls: calls });
    for (const call of calls) {
      if (await stopped()) return halted();
      const args = cleanArgs(call.function.name, parseArgs(call.function.arguments), newest);
      // A tool in use keeps its skill on the list, with its neighbours such as the code run after a code check.
      const used = skillOf(call.function.name);
      if (used) useLoaded(loaded, used);
      let forModel: string;
      if (call.function.name === "use_skill" || call.function.name === "load_tools") {
        forModel = skillLoaded(loaded, args);
      } else if (!AGENT_TOOLS.some((name) => name === call.function.name)) {
        forModel = "Error: this tool is unavailable in the research chat.";
        record({ tool: call.function.name, args, ok: false, error: "tool unavailable" });
      } else if (args === null) {
        forModel = "Error: the tool arguments were not valid JSON.";
        record({ tool: call.function.name, args: call.function.arguments, ok: false, error: "invalid arguments" });
      } else {
        try {
          const out = await runTool(call.function.name, args);
          forModel = out.forModel;
          keep(steps, record, call.function.name, args, out);
          if (call.function.name === "check_strategy_code") checked = true;
          const status = (out.forUser as { status?: unknown } | undefined)?.status;
          if ((call.function.name === "submit_job" || call.function.name === "get_job") && status === "queued") waiting = true;
        } catch (e) {
          const msg = e instanceof Error ? e.message : "tool failed";
          forModel = `Error: ${msg}`;
          const closed = (e as { run?: AgentStep["closed"] } | null)?.run;
          const say = (e as { say?: string } | null)?.say ?? (/call test_idea again/i.test(msg) ? "Not run yet: the agent's code was refused and it was told to fix it." : undefined);
          record({ tool: call.function.name, args, ok: false, error: msg, ...(say ? { say } : {}), ...(closed ? { closed } : {}) });
        }
      }
      outputs.push(forModel);
      messages.push({ role: "tool", tool_call_id: call.id, content: forModel.slice(0, AI_SETTINGS.maxToolChars) });
    }
    // The same refusal twice: asking again only uses up the free allowance. Code written by the model may still be fixed.
    const [before, after] = steps.filter((s) => !s.ok).slice(-2);
    if (after && before.error === after.error && !steps.some((s) => s.ok))
      return { ok: true, text: refused(steps) ?? `**Nothing ran.** ${after.say ?? plainError(after.error ?? "")}`, providers, steps };
    // A code check that keeps failing: two fixes are enough, and the user sees why rather than a long silence.
    const failedChecks = steps.filter((s) => s.ok && s.tool === "check_strategy_code" && (s.result as { ok?: unknown } | undefined)?.ok === false);
    if (failedChecks.length >= MAX_CODE_CHECKS) {
      const errors = ((failedChecks.at(-1)!.result as { errors?: unknown }).errors ?? []) as unknown[];
      return { ok: true, text: `**Nothing ran.** The strategy code failed its check ${failedChecks.length} times, so I stopped. Last errors: ${errors.map(String).join("; ") || "none listed"}.`, providers, steps };
    }
    // 2. Spec: a card waits for the user, so the model has nothing to add to it.
    if (steps.some((s) => s.ok && isCard(s.result))) return { ok: true, text: CARD_TEXT, providers, steps };
  }
  return { ok: false, error: "The agent used all its steps without an answer.", steps };
}

/**
 * What one provider decides to do with a question, asked exactly as the agent would ask it. No tool is run: a look up is
 * answered with `lookedUp` and the model is asked again, as in a real chat. `right` ends it early when a step is already
 * the one wanted. `looks` counts the look ups before it. Used by the model test in Settings.
 */
export async function firstDecision(history: ChatMessage[], provider: Provider, env: Env, lookedUp: string, right: (s: Decision) => boolean,
  fetcher: typeof fetch = fetch, meter?: Meter, lessons: string[] = [], system?: string): Promise<(Decision & { looks: number; reminded: boolean; fromWords: boolean }) | { waitMs: number } | { error: string }> {
  const t = targets(env).find((x) => x.provider === provider);
  if (!t) return { error: "has no key set" };
  const chat = trimHistory(history);
  const loaded = startingSkills(chat.findLast((m) => m.role === "assistant")?.content ?? "", chat.at(-1)?.content);
  const messages = opening(chat, new Date(), undefined, lessons, system, fittingSkills(loaded, false), earlierNote(history, chat), settledFacts(history));
  const reminder = reminderFor(history);
  const reading = { words: plainWords(ownWords(history).join("\n")), pasted: pastedRule(history) || undefined, latest: history.at(-1)?.content };
  /** A test is judged by the card it becomes, since that is what the user sees and runs. */
  const onCard = (c: Decision["calls"][number]) => (c.name === "test_idea" ? { ...c, args: draftSent(c.args, reading).args } : c);
  let reminded = false, again = false, looks = 0;
  try {
    for (;;) {
      const tools = offeredTools(loaded, false);
      const request = prepare(t, messages, tools, isGemini(provider) ? AI_SETTINGS.geminiRequestTokens : AI_SETTINGS.requestTokens);
      const reply = await metered(meter, t, request, fetcher, timeoutFor(provider)).catch((e: unknown) => {
        // The chat asks once more after a badly written call, so the test does too.
        if (again || !(e instanceof ProviderError) || e.kind !== "retry" || e.waitMs !== undefined) throw e;
        again = true;
        return null;
      });
      if (!reply) continue;
      const step = { content: reply.content, calls: reply.toolCalls.map((c) => onCard({ name: c.function.name, args: cleanArgs(c.function.name, parseArgs(c.function.arguments), reading.latest ?? "") })) };
      const how = { looks, reminded, fromWords: false };
      if (right(step)) return { ...step, ...how };
      if (!step.calls.length && reminder && holdsBack(step.content)) {
        if (!reminded) {
          reminded = true;
          messages.push({ role: "assistant", content: reply.content }, { role: "user", content: reminder.note });
          continue;
        }
        if (reminder.card) return { content: step.content, calls: [onCard({ name: "test_idea", args: {} })], ...how, fromWords: true };
      }
      if (looks === 2 || !step.calls.length) return { ...step, ...how };
      const decided = step.calls.filter((c) => !LOOK_UPS.has(c.name));
      if (decided.length) return { ...step, calls: decided, ...how };
      looks++;
      messages.push({ role: "assistant", content: reply.content, tool_calls: reply.toolCalls });
      reply.toolCalls.forEach((c, i) => messages.push({ role: "tool", tool_call_id: c.id, content: c.function.name === "use_skill" ? skillLoaded(loaded, step.calls[i].args) : lookedUp }));
    }
  } catch (e) {
    if (e instanceof ProviderError && e.waitMs !== undefined) return { waitMs: e.waitMs };
    return { error: e instanceof ProviderError ? e.message : "failed" };
  }
}

export function gate(live: Words): Words {
  const marker = "OUT_OF_SCOPE";
  let held = "", open = false, shut = false, all = "";
  return {
    text(delta) {
      // Words that look like a result are not streamed: the finished answer is checked first.
      all += delta;
      if (shut) return;
      if (looksLikeResult(all)) {
        shut = true;
        if (open) live.reset();
        open = false;
        return;
      }
      if (open) return live.text(delta);
      held += delta;
      const start = held.trimStart();
      if (!start || marker.startsWith(start) || start.startsWith(marker)) return;
      open = true;
      live.text(held);
    },
    reset() {
      held = all = "";
      shut = false;
      if (open) live.reset();
      open = false;
    },
  };
}

