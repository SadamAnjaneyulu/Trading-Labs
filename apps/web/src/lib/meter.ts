/**
 * Keeps each model provider inside its free allowance, counted over every chat. Pure: the calls already
 * made are passed in. The provider's own refusal stays the backstop, so these numbers can be a little off.
 */
import type { Provider } from "./agentProviders";

export type CallRow = { at: Date; outcome: string; tokensIn: number; tokensOut: number };

/** What one finished call is recorded with. No prompt, no answer and no key. */
export type CallResult = { outcome: string; ms: number; tokensIn: number; tokensOut: number; estimated: boolean };

/** `wait` in milliseconds when the provider is full, otherwise `done` to record how the call ended. */
export type Reservation = { wait: number; busy?: boolean;
  /** Only the share kept for the chat is left, and this call is a test. */
  kept?: boolean } | { done: (result: CallResult) => Promise<void> };
export type Meter = { reserve: (provider: Provider, model: string, tokens: number) => Promise<Reservation> };

type Limit = {
  /** Calls that may be running at once. */
  running: number;
  perMinute?: number;
  tokensPerMinute?: number;
  perDay?: number;
  tokensPerDay?: number;
  /** Cloudflare counts "neurons", priced by the token. */
  neuronsPerDay?: number;
  /** Where the day starts. Without it the last 24 hours are counted. */
  dayZone?: string;
};

/** Free plan limits as read on 2026-12-24 (console.groq.com/docs/rate-limits, Cloudflare's Workers AI pricing). Google no longer prints its own, so the two Gemini rows are a developer's reading. */
export const LIMITS: Record<Provider, Limit> = {
  groq: { running: 2, perMinute: 10, perDay: 100, tokensPerMinute: 8_000, tokensPerDay: 200_000 },
  gemini: { running: 2, perMinute: 5, tokensPerMinute: 250_000, perDay: 20, dayZone: "America/Los_Angeles" },
  gemini_lite: { running: 3, perMinute: 15, tokensPerMinute: 250_000, perDay: 500, dayZone: "America/Los_Angeles" },
  cloudflare: { running: 3, neuronsPerDay: 10_000, dayZone: "UTC" },
  groq_small: { running: 2, perMinute: 10, perDay: 100, tokensPerMinute: 8_000, tokensPerDay: 200_000 },
  /** Free tier, no payment method linked: gpt-oss-120b, read on 2026-12-26 at docs.sambanova.ai/docs/en/models/rate-limits. */
  sambanova: { running: 2, perMinute: 20, perDay: 20, tokensPerDay: 200_000, dayZone: "UTC" },
  /** Models ending in :free and the openrouter/free router, with under 10 credits ever bought, read on 2026-12-26 at openrouter.ai/docs/api-reference/limits. */
  openrouter: { running: 2, perMinute: 20, perDay: 50, dayZone: "UTC" },
  nvidia: { running: 1 },
};

const MINUTE = 60_000, DAY = 86_400_000;
/** A call still unfinished after this long was lost with its server and no longer holds a place. */
export const RUNNING_FOR_MS = 45_000;
export const neurons = (tokensIn: number, tokensOut: number) => (tokensIn * 31_818 + tokensOut * 68_182) / 1_000_000;

/** Milliseconds since midnight in a time zone. */
function intoDay(zone: string, now: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now);
  const n = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return ((n("hour") * 60 + n("minute")) * 60 + n("second")) * 1000 + now.getUTCMilliseconds();
}

export const OVERLOADED = "is overloaded", TOO_LATE = "did not answer in time";
/** A provider that was overloaded is left alone this long, so each new question does not wait for it to fail again. */
const REST = 10 * MINUTE;
/** How long an overloaded provider still rests. 0 when its newest finished call did not end that way. */
export function restFor(rows: CallRow[], now: Date): number {
  const last = rows.filter((r) => r.outcome !== "pending").sort((a, b) => b.at.getTime() - a.at.getTime())[0];
  return last && (last.outcome.startsWith(OVERLOADED) || last.outcome === TOO_LATE) ? Math.max(0, last.at.getTime() + REST - now.getTime()) : 0;
}

/** The model test may use this much of a day's allowance. The rest is kept for the chat. */
export const TEST_SHARE = 0.5;

const sum = (rs: CallRow[]) => rs.reduce((n, r) => n + r.tokensIn + r.tokensOut, 0);

/** How much of the day's free allowance is used, from 0 to 1, with a call of about `tokens` added when given. Null when no limit is known. */
export function usedToday(rows: CallRow[], provider: Provider, now: Date, tokens = 0): number | null {
  const limit = LIMITS[provider], t = now.getTime();
  const since = limit.dayZone ? t - intoDay(limit.dayZone, now) : t - DAY;
  const day = rows.filter((r) => r.at.getTime() > since), next = tokens > 0 ? 1 : 0;
  const parts = [
    ...(limit.perDay ? [(day.length + next) / limit.perDay] : []),
    ...(limit.tokensPerDay ? [(sum(day) + tokens) / limit.tokensPerDay] : []),
    ...(limit.neuronsPerDay ? [(day.reduce((n, r) => n + neurons(r.tokensIn, r.tokensOut), 0) + (next ? neurons(tokens, 500) : 0)) / limit.neuronsPerDay] : []),
  ];
  return parts.length ? Math.max(...parts) : null;
}

/** How long until a call of about `tokens` fits. 0 is now. `share` is how much of the day's allowance it may reach. */
export function waitFor(rows: CallRow[], provider: Provider, tokens: number, now: Date, share = 1): number {
  const limit = LIMITS[provider], t = now.getTime();
  if ((usedToday(rows, provider, now, tokens) ?? 0) > share) {
    if (limit.dayZone) return DAY - intoDay(limit.dayZone, now);
    const oldest = rows.map((r) => r.at.getTime()).filter((at) => at > t - DAY);
    return oldest.length ? Math.min(...oldest) + DAY - t : 0;
  }

  const running = rows.filter((r) => r.outcome === "pending" && t - r.at.getTime() < RUNNING_FOR_MS);
  if (running.length >= limit.running) return 3_000;

  // The oldest calls of the last minute leave the count first: wait for as many as it takes.
  const minute = rows.filter((r) => t - r.at.getTime() < MINUTE).sort((a, b) => a.at.getTime() - b.at.getTime());
  for (let gone = 0; gone < minute.length; gone++) {
    const left = minute.slice(gone);
    const fits = (limit.perMinute === undefined || left.length < limit.perMinute) &&
      (limit.tokensPerMinute === undefined || sum(left) + tokens <= limit.tokensPerMinute);
    if (fits) return gone === 0 ? 0 : minute[gone - 1].at.getTime() + MINUTE - t;
    if (gone === minute.length - 1) return left[0].at.getTime() + MINUTE - t;
  }
  return 0;
}
