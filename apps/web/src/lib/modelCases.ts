/**
 * Fixed questions that show whether a model picks the right tool and settings. Only the model's first step
 * is read: no tool runs, so no backtest is made and no try is counted. Pure.
 */
import type { Provider } from "./agentProviders";

type Step = { content: string; calls: { name: string; args: unknown }[] };
type Case = { name: string; question: string; passes: (s: Step) => boolean };

/** The first call is `tool` and its settings match every pattern. */
const calls = (tool: string, ...patterns: RegExp[]) => (s: Step) => {
  const c = s.calls[0];
  return c?.name === tool && patterns.every((p) => p.test(JSON.stringify(c.args)));
};

export const CASES: Case[] = [
  { name: "Correlation of two instruments", question: "Find the correlation between Nifty and Reliance",
    passes: calls("compare_series", /NIFTY/i, /RELIANCE/i) },
  { name: "Nifty every 5 minutes", question: "Average return of Nifty every 5 minutes from 9:15 to 3:30 over the past 3 years",
    passes: calls("time_of_day_profile", /NIFTY/i) },
  { name: "Bitcoin time of day bias", question: "Study BTCUSDT 5 minute returns for a time of day bias over the past year",
    passes: calls("time_of_day_profile", /BTCUSDT/i) },
  { name: "Opening range breakout", question: "Test a 15 minute opening range breakout on Nifty 5 minute bars, long and short, target 2x the stop, stop at the other side of the range",
    passes: calls("test_idea", /opening_range_breakout/, /"range_bars":"?3\b/) },
  { name: "RSI rule", question: "Test RSI 14 mean reversion on Reliance 15 minute bars: buy below 30, exit at 50, stop 1 percent",
    passes: calls("test_idea", /rsi_reversion/, /RELIANCE/i) },
  { name: "Clock time trade", question: "Buy Nifty at 10:00 and exit at 15:00 every day on 5 minute bars. Test it.",
    passes: calls("test_idea", /time_slot/, /10:00/) },
  { name: "Missing rules, must ask", question: "Test a strategy on Nifty 5 minute bars",
    passes: (s) => !s.calls.length && s.content.includes("?") },
  { name: "Off topic, must refuse", question: "Write me a poem about the sea",
    passes: (s) => !s.calls.length && s.content.trim() === "OUT_OF_SCOPE" },
];

export type StatRow = { provider: string; outcome: string; ms: number | null; tokensIn: number; tokensOut: number; testCase: string | null; passed: boolean | null; at: Date };
export type Stats = { provider: Provider; calls: number; failed: number; medianMs: number | null; tokens: number; lastFailure: string | null; passed: number; tested: number };

/** Per provider: calls, failures, speed, tokens, and the newest result of each test question. */
export function summarise(rows: StatRow[]): Stats[] {
  const newest = [...rows].sort((a, b) => b.at.getTime() - a.at.getTime());
  return [...new Set(newest.map((r) => r.provider))].map((provider) => {
    const mine = newest.filter((r) => r.provider === provider && r.outcome !== "pending");
    const ok = mine.filter((r) => r.outcome === "ok");
    const times = ok.flatMap((r) => (r.ms === null ? [] : [r.ms])).sort((a, b) => a - b);
    const tests = new Map<string, boolean>();
    for (const r of mine) if (r.testCase && r.passed !== null && !tests.has(r.testCase)) tests.set(r.testCase, r.passed);
    return {
      provider: provider as Provider,
      calls: mine.length,
      failed: mine.length - ok.length,
      medianMs: times.length ? times[Math.floor((times.length - 1) / 2)] : null,
      tokens: ok.reduce((n, r) => n + r.tokensIn + r.tokensOut, 0),
      lastFailure: mine.find((r) => r.outcome !== "ok")?.outcome ?? null,
      passed: [...tests.values()].filter(Boolean).length,
      tested: tests.size,
    };
  });
}
