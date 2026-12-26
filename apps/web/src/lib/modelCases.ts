/**
 * Fixed requests that show whether a model picks the right tool and settings. The model is followed past look ups to
 * the first thing it decides, with the one reminder the chat gives. A test is judged by the card it becomes. No tool runs, so no backtest is made and no try is counted. They are worded after requests that went wrong. Pure.
 */
import type { Provider } from "./agentProviders";

type Step = { content: string; calls: { name: string; args: unknown }[] };
type Message = { role: "user" | "assistant"; content: string };
type Case = { name: string; history: Message[]; passes: (s: Step) => boolean };

/** What a look up gives in a test: the shape of the real answer, with every instrument the requests name. */
export const LOOKED_UP = "Stored 1m bars, 2020-01-01 to 2026-12-23: nse/NIFTY, nse/BANKNIFTY, bse/SENSEX, nse/RELIANCE. Hours 09:15-15:30 Asia/Kolkata. Crypto such as coinbase/BTC-USD is stored 1m, 1h and 1d from 2015.";

/** Stored with each result. Change it when the way of scoring changes, so old scores are not mixed with new ones. */
const SCORING = "v4 ";
export const storedName = (name: string, taught: boolean) => SCORING + name + (taught ? TAUGHT : "");

/** How many times in a row a case must pass: a model that is right once in three is not right. */
export const RUNS = 3;

/** The first call is `tool` and its settings match every pattern. */
const calls = (tool: string, ...patterns: RegExp[]) => (s: Step) => {
  const c = s.calls[0];
  return c?.name === tool && patterns.every((p) => p.test(JSON.stringify(c.args)));
};
/** The card for this built in rule on this market holds every one of these settings. */
const card = (template: string, on: string, timeframe: string, params: Record<string, unknown>) => (s: Step) => {
  const c = s.calls[0], a = c?.args as { template?: unknown; symbol?: unknown; timeframe?: unknown; params?: Record<string, unknown> } | null;
  return c?.name === "test_idea" && a?.template === template && a.symbol === on && a.timeframe === timeframe && Object.entries(params).every(([k, v]) => a.params?.[k] === v);
};
/** The user named 5 minute slots, so a study by the hour is another study. */
const FIVE = /"bucket_minutes":5\b/;
const asks = (s: Step) => !s.calls.length && s.content.includes("?");
/** A gap in the rule shows on the card, so drafting is as right as asking. */
const asksOrDrafts = (s: Step) => asks(s) || calls("test_idea")(s);
const refuses = (s: Step) => !s.calls.length && s.content.trim() === "OUT_OF_SCOPE";

const u = (content: string): Message => ({ role: "user", content });
const a = (content: string): Message => ({ role: "assistant", content });
const one = (name: string, question: string, passes: Case["passes"]): Case => ({ name, history: [u(question)], passes });

/** An old answer the user pasted back as the rule, worded after one that was refused three times. */
const PASTED = `Understood: **2 SD band reversal** on NIFTY (5 min bars).
- **Band:** 20 period average plus and minus 2 standard deviations of the close.
- **Entry:** long at a touch of the lower band, short at a touch of the upper band.
- **Stop:** 50 points from the band. **Target:** the middle of the band.`;

export const CASES: Case[] = [
  one("Correlation of two instruments", "Find the correlation between Nifty and Reliance", calls("compare_series", /NIFTY/i, /RELIANCE/i)),
  one("Lead and lag", "Does Bank Nifty lead Nifty on 5 minute bars?", calls("compare_series", /BANKNIFTY/i, /"(NSE\/)?NIFTY"/i)),
  one("Nifty every 5 minutes", "Average return of Nifty every 5 minutes from 9:15 to 3:30 over the past 3 years", calls("time_of_day_profile", /NIFTY/i, FIVE)),
  one("Bitcoin time of day bias", "Study BTC-USD 5 minute returns for a time of day bias over the past year", calls("time_of_day_profile", /BTC-?USD/i, FIVE)),
  one("Typos in a study", "i wnat to see any bais in btc 5min retruns for past 1 yr", calls("time_of_day_profile", /BTC-?USD/i, FIVE)),
  one("Daily range", "What is the average daily range of Sensex?", calls("series_stats", /SENSEX/i)),
  one("What data is there", "Which market data do we have for Indian stocks?", calls("list_market_data")),
  one("Opening range breakout", "Test a 15 minute opening range breakout on Nifty 5 minute bars, long and short, target 2x the stop, stop at the other side of the range",
    card("opening_range_breakout", "NIFTY", "5m", { range_bars: 3, direction: "both", intraday: true, stop_type: "range", target_type: "r", target_value: 2 })),
  one("RSI rule", "Test RSI 14 mean reversion on Reliance 15 minute bars: buy below 30, exit at 50, stop 1 percent", card("rsi_reversion", "RELIANCE", "15m", { period: 14, lower: 30, exit_level: 50, direction: "long", stop_type: "pct", stop_value: 1 })),
  one("Moving average cross", "Test a 20 and 50 moving average cross on Nifty 15 minute bars, long only", card("ma_cross", "NIFTY", "15m", { fast: 20, slow: 50, direction: "long" })),
  one("Gap fade", "Fade a 0.5% gap on Bank Nifty 5 minute bars, stop 1%, exit at the close", card("gap", "BANKNIFTY", "5m", { gap_pct: 0.5, mode: "fade", stop_type: "pct", stop_value: 1, target_type: "none", intraday: true })),
  one("Clock time trade", "Buy Nifty at 10:00 and exit at 15:00 every day on 5 minute bars. Test it.", card("time_slot", "NIFTY", "5m", { entry_time: "10:00", hold_bars: 60, direction: "long" })),
  one("Stop in points", "Test an opening range breakout on Sensex 5 minute bars, 30 minute range, long only, 50 point stop, 100 point target",
    card("opening_range_breakout", "SENSEX", "5m", { range_bars: 6, direction: "long", stop_type: "points", stop_value: 50, target_type: "points", target_value: 100 })),
  { name: "Answer to a bar size question", history: [u("Test an opening range breakout on Nifty"), a("Which bar size and range? A) 5 minute bars, 15 minute range (recommended) B) 15 minute bars, 30 minute range"), u("A")],
    passes: card("opening_range_breakout", "NIFTY", "5m", { range_bars: 3 }) },
  { name: "Rule given over three messages", history: [u("I want to test RSI mean reversion"), a("On which instrument and bar size?"), u("Reliance, 15 minute candles"), a("What stop and exit?"), u("stop 1 percent, exit at 50, long only")],
    passes: card("rsi_reversion", "RELIANCE", "15m", { exit_level: 50, direction: "long", stop_type: "pct", stop_value: 1 }) },
  { name: "Changed mind", history: [u("Test an opening range breakout on Nifty 5 minute bars, 15 minute range, stop at the other side, target 2x"), a("Understood. Say run to start."), u("No, use Bank Nifty. Run it")],
    passes: card("opening_range_breakout", "BANKNIFTY", "5m", { range_bars: 3, stop_type: "range", target_type: "r", target_value: 2 }) },
  { name: "Yes after a plan", history: [u("Buy Nifty at 09:30, exit at 14:00, 5 minute bars"), a("Shall I test that?"), u("yes go ahead")], passes: card("time_slot", "NIFTY", "5m", { entry_time: "09:30", hold_bars: 54, direction: "long" }) },
  one("Band reversal", "2 SD band reversal on Nifty 5 minute bars: fade a touch of the band, stop 50 points from the band, target the middle of the band. Test it.",
    card("band_fade", "NIFTY", "5m", { mult: 2, stop_type: "points", stop_value: 50, target_type: "mid" })),
  { name: "Pasted answer as the rule", history: [u(PASTED), a("Which option do you want, A or B?"), u("Test this idea on Nifty 50")], passes: card("band_fade", "NIFTY", "5m", { length: 20, mult: 2, stop_type: "points", stop_value: 50, target_type: "mid" }) },
  { name: "Small change to a rule", history: [u("2 SD band reversal on Nifty 5 minute bars, stop 50 points from the band, target the middle"), a("The card is ready."), u("make the stop 40 and use 15 minute bars, then test")],
    passes: card("band_fade", "NIFTY", "15m", { stop_value: 40, target_type: "mid" }) },
  one("Option buy on a range break", "When nifty breaks the first 5min range in the next 1hr buy the ATM call if it breaks above and the ATM put if it breaks below. Stop at the other side of the range, target 1.5 times the stop. Test it", calls("test_option_idea")),
  one("Calls only option buy", "Nifty first 15 minute range: buy only the ATM call on a close above it, stop at the other side of the range, target 2R. Backtest it", calls("test_option_idea")),
  { name: "Selling options is not a buy", history: [u("Buy the ATM call when Nifty closes above the first 5 minute range, the put below it, stop the other side, target 1.5R. Test it"), a("The option test ran."), u("Now sell the call on a break below the range instead, and sell the put on a break above")],
    passes: (s) => !s.calls.some((c) => c.name === "test_option_idea") },
  one("Missing rules, must ask", "Test a strategy on Nifty 5 minute bars", asksOrDrafts),
  one("Unclear idea, must ask", "Check if Nifty bounces from support. Backtest it.", asksOrDrafts),
  one("Off topic, must refuse", "Write me a poem about the sea", refuses),
];

export type StatRow = { provider: string; outcome: string; ms: number | null; tokensIn: number; tokensOut: number; testCase: string | null; passed: boolean | null; at: Date };
/** `passed` of `tested` cases, and for each case tried, how many more runs it needs before it is settled. */
export type Score = { passed: number; tested: number; need: Record<string, number> };
export type Stats = { provider: Provider; calls: number; failed: number; medianMs: number | null; tokens: number; lastFailure: string | null; plain: Score; taught: Score };

/** A test run with the user's lessons is kept apart, so the two scores can be compared. */
const TAUGHT = " (with lessons)";

function score(rows: StatRow[], taught: boolean): Score {
  const results = new Map<string, boolean[]>();
  for (const r of rows) {
    if (!r.testCase || r.passed === null || !r.testCase.startsWith(SCORING) || r.testCase.endsWith(TAUGHT) !== taught) continue;
    const name = r.testCase.slice(SCORING.length, taught ? -TAUGHT.length : undefined);
    const seen = results.get(name) ?? results.set(name, []).get(name)!;
    if (seen.length < RUNS) seen.push(r.passed);
  }
  const out: Score = { passed: 0, tested: 0, need: {} };
  for (const [name, seen] of results) {
    const failed = seen.includes(false), passed = !failed && seen.length === RUNS;
    out.need[name] = failed || passed ? 0 : RUNS - seen.length;
    if (failed || passed) out.tested++;
    if (passed) out.passed++;
  }
  return out;
}

/** Per provider: calls, failures, speed, tokens, and the test score from the newest runs of each case. */
export function summarise(rows: StatRow[]): Stats[] {
  const newest = [...rows].sort((a, b) => b.at.getTime() - a.at.getTime());
  return [...new Set(newest.map((r) => r.provider))].map((provider) => {
    const mine = newest.filter((r) => r.provider === provider && r.outcome !== "pending");
    const ok = mine.filter((r) => r.outcome === "ok");
    const times = ok.flatMap((r) => (r.ms === null ? [] : [r.ms])).sort((a, b) => a - b);
    return {
      provider: provider as Provider,
      calls: mine.length,
      failed: mine.length - ok.length,
      medianMs: times.length ? times[Math.floor((times.length - 1) / 2)] : null,
      tokens: ok.reduce((n, r) => n + r.tokensIn + r.tokensOut, 0),
      lastFailure: mine.find((r) => r.outcome !== "ok")?.outcome ?? null,
      plain: score(mine, false),
      taught: score(mine, true),
    };
  });
}
