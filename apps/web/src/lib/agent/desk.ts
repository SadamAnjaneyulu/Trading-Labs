/**
 * The desk's own answers, which need no model: a whole rule drafted from the user's words, the opening range breakout
 * on every stock, and the band fade on each index. The route stage tries these first, so the free allowance goes
 * only to questions that need a model.
 */
import { CARD_TEXT, isCard } from "../card";
import { STOPPED } from "../chatView";
import { checksVerdict } from "../checks";
import { codeAnswer } from "../answer";
import { plainError } from "../plainError";
import { ownMessages, pastedRule } from "../pasted";
import { allStocksCall, bandPlan, namedSetup, onlyChanges, plainWords, readyToRun, saysRun, setupsNamed, type AllStocksCall, type BandPlan } from "../research/setups";
import { cardSettings } from "../research/optionIdea";
import { draftsAlone, FROM_WORDS, NO_VOLATILITY_FILTER, VOLATILITY_FILTER } from "./gates";
import type { AgentReply, AgentStep, ChatMessage, ToolOutput, ToolRunner } from "./types";

/** Keeps what a tool gave, with every card it drafted. The same card is not kept twice when a model asks for it twice. */
export function keep(steps: AgentStep[], record: (s: AgentStep) => void, tool: string, args: unknown, out: ToolOutput) {
  for (const o of [out, ...(out.more ?? [])]) {
    const card = isCard(o.forUser) ? o.forUser : null;
    const same = card?.problems && steps.some((s) => isCard(s.result) && s.result.args.symbol === card.args.symbol && JSON.stringify([s.result.args.template, s.result.args.params, s.result.code]) === JSON.stringify([card.args.template, card.args.params, card.code]));
    if (!same) record({ tool, args: card?.args ?? args, ok: true, result: o.forUser, ...(o.runId ? { runId: o.runId } : {}), ...(o.read ? { read: o.read } : {}) });
  }
}

/** A card filled from the user's words with no model, or null when that is not possible. */
export async function cardFromWords(why: string, runTool: ToolRunner, record: (s: AgentStep) => void, steps: AgentStep[], args: object = {}, tool = "test_idea"): Promise<AgentReply | null> {
  try {
    const out = await runTool(tool, args);
    if (!isCard(out.forUser)) return null;
    keep(steps, record, tool, {}, out);
    return { ok: true, text: `${why}\n\n${CARD_TEXT}`, providers: [], steps };
  } catch (e) {
    const say = (e as { say?: string } | null)?.say;
    // An option buy is drafted on the option test's card, not left as a refusal the user has to get round.
    if (tool === "test_idea" && say && OPTION_BUY.test(say)) return cardFromWords(why, runTool, record, steps, {}, "test_option_idea");
    return say ? { ok: true, text: `**Nothing ran.** ${say}`, providers: [], steps } : null;
  }
}

/** Shown when a pasted card was read without a model. */
export const PASTED_CARD_READ = "I read the card you pasted, row by row, with your changes after it.";

/** The refusal a rule test gives for an option buy, which the option test drafts instead. */
const OPTION_BUY = /this is an option buy/i;

/** A test card the user copied back from the page: its rows are the rule, so no model is needed to read it. */
export const pastedOptionCard = (words: string) => /^\s*Trade\s*\([^)\n]*\)\s*$/im.test(words) && Object.keys(cardSettings(words)).length >= 3;

/** The all stocks test started from the user's words, without a model. Its answer is written here, not by a model. */
async function runAllStocks(call: AllStocksCall, runTool: ToolRunner, record: (s: AgentStep) => void, steps: AgentStep[]): Promise<AgentReply> {
  const p = call.params;
  const side = p.direction === "both" ? "long or short" : `${p.direction} only`;
  const open = 9 * 60 + 15, end = open + p.range_bars * Number.parseInt(call.timeframe, 10);
  const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const rule = `Understood: opening range breakout on every stored NSE stock.\n\n- Range: ${clock(open)} to ${clock(end)}\n- Entry: next bar's open after the first ${call.timeframe.replace("m", " minute")} close outside the range, ${side}, once a day\n- Exit: stop at the other side of the range, target ${p.target_value} times the risk, closed the same day\n- Data: all stored days, newest 30% held back`;
  try {
    const out = await runTool("test_idea", call);
    record({ tool: "test_idea", args: call, ok: true, result: out.forUser, ...(out.runId ? { runId: out.runId } : {}) });
    if (isCard(out.forUser)) return { ok: true, text: `${rule}\n\n${CARD_TEXT}`, providers: [], steps };
    const running = out.forModel.startsWith("This test is already running") ? "This test is already running." : "The test has started.";
    return { ok: true, text: `${rule}\n\n${running} It takes about 15 to 30 minutes. No result yet. The run page shows in sample results by sector first.`, providers: [], steps };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "it failed";
    record({ tool: "test_idea", args: call, ok: false, error: msg });
    return { ok: true, text: `${rule}\n\n**The test did not start.** ${msg}`, providers: [], steps };
  }
}

/** A band fade the desk can read without a model: one test per index, and the answer written from their results. */
async function runBand(plan: BandPlan, runTool: ToolRunner, record: (s: AgentStep) => void, steps: AgentStep[], stopped: () => Promise<boolean>): Promise<AgentReply> {
  if (plan.ask) return { ok: true, text: plan.ask, providers: [], steps };
  const lines: string[] = [];
  for (const call of plan.calls) {
    if (steps.some((s) => isCard(s.result) && s.result.args.symbol === call.symbol)) continue;
    if (await stopped()) return { ok: false, error: STOPPED, steps };
    try {
      const out = await runTool("test_idea", call);
      keep(steps, record, "test_idea", call, out);
      const checks = out.forUser as Parameters<typeof checksVerdict>[0] | undefined;
      lines.push(`- **${call.symbol}**: ${checks?.steps?.length ? checksVerdict(checks).text : "ran."}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "it failed";
      record({ tool: "test_idea", args: call, ok: false, error: msg });
      lines.push(`- **${call.symbol}**: did not run. ${(e as { say?: string }).say ?? plainError(msg)}`);
    }
  }
  const [first] = plan.calls;
  const rule = `Understood: ${first.entry}, each index with its own bands, ${first.params.direction === "both" ? "long and short" : `${first.params.direction} only`}, ${first.timeframe.replace("m", " minute")} bars. Exit: ${first.exit}.`;
  if (steps.some((s) => s.ok && isCard(s.result))) {
    const failed = lines.filter((l) => l.includes("did not run"));
    // The rule is not repeated in words: they would go out of date when the user changes the card.
    return { ok: true, text: [CARD_TEXT, ...failed, `I assumed: ${plan.assumed.join("; ")}.`].join("\n\n"), providers: [], steps };
  }
  const results = codeAnswer(steps);
  return { ok: true, text: `${rule}\n\n${results ?? `Nothing ran.\n\n${lines.join("\n")}`}\n\nI assumed: ${plan.assumed.join("; ")}.`, providers: [], steps };
}

/** What the route stage found out about the chat, for the model stage that follows when the desk could not answer. */
export type Routed = { said: string[]; newest: string; waitingCard: boolean; wholeRule: boolean; goOn: boolean };

/**
 * Route: the answers the desk gives without a model, tried in order. Null with what was learned when the question
 * needs a model.
 */
export async function deskRoute(history: ChatMessage[], chat: ChatMessage[], runTool: ToolRunner, record: (s: AgentStep) => void, steps: AgentStep[],
  stopped: () => Promise<boolean>): Promise<{ reply: AgentReply } | { routed: Routed }> {
  const halted = { reply: { ok: false as const, error: STOPPED, steps } };
  const all = allStocksCall(chat.filter((m) => m.role === "user").map((m) => m.content));
  if (all) return await stopped() ? halted : { reply: await runAllStocks(all, runTool, record, steps) };

  const said = ownMessages(history);
  // "B" answers the band test's own bar size question, and no other question.
  const otherB = said.some((w) => /^\s*b\s*[).]?\s*$/i.test(w)) && !history.some((m) => m.role === "assistant" && m.content.includes("One thing you did not say: the bar size"));
  const band = otherB ? null : bandPlan(said);
  // A later "yes" after the tests have run is for the model: the same idea is not tested twice unasked.
  const bandDone = !namedSetup("band_fade", said.at(-1) ?? "") && history.some((m) => m.role === "assistant" && /test_idea [^\n]*"template":"band_fade"[^\n]*\(run id/.test(m.content));
  if (band && !bandDone) return await stopped() ? halted : { reply: await runBand(band, runTool, record, steps, stopped) };

  // A change that asks for a filter the tests do not have. A whole new rule still gets its card, which names what is left out.
  const asksFilter = history.at(-1)!.content;
  if (VOLATILITY_FILTER.test(asksFilter) && !setupsNamed(plainWords(asksFilter)).length && history.some((m) => m.role === "assistant" && /\(run id|card drafted, not run/.test(m.content)))
    return { reply: { ok: true, text: NO_VOLATILITY_FILTER, providers: [], steps } };

  // A pasted option card is read row by row: asking a model to read it again only invites questions it already answers.
  if (pastedOptionCard(history.at(-1)!.content)) {
    if (await stopped()) return halted;
    const card = await cardFromWords(PASTED_CARD_READ, runTool, record, steps, {}, "test_option_idea");
    if (card) return { reply: card };
  }

  const alone = draftsAlone(history);
  if (alone) {
    if (await stopped()) return halted;
    const drafted = await cardFromWords(FROM_WORDS, runTool, record, steps, { template: alone });
    if (drafted) return { reply: drafted };
  }

  // A card waiting on the page: nothing has run since it was drafted.
  const waitingCard = history.findLastIndex((m) => m.role === "assistant" && m.content.includes("card drafted, not run")) > history.findLastIndex((m) => m.role === "assistant" && /\(run id/.test(m.content));
  const newest = history[history.length - 1].content;
  if (waitingCard && onlyChanges(newest)) {
    if (await stopped()) return halted;
    const changed = await cardFromWords(FROM_WORDS, runTool, record, steps);
    if (changed) return { reply: changed };
  }
  // The rule may be spread over messages, or be an old answer the user pasted: "test it" is then not missing anything.
  const wholeRule = readyToRun(plainWords([pastedRule(history), ...said].join("\n"))) && !history.some((m) => m.role === "assistant" && /\(run id/.test(m.content));
  const goOn = newest.length < 120 && (saysRun(newest) || /\b(test|run)\b/i.test(newest));
  return { routed: { said, newest, waitingCard, wholeRule, goOn } };
}
