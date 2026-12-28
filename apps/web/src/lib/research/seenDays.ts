/**
 * Who has already seen which days of an instrument, and which days are left for a fair final exam. Pure, unit tested.
 * Dates are calendar days, both ends included. The engine says how many of them are trading days.
 */
import type { Study } from "./studies";
import { isShare, sameMove, underlying } from "./underlying";

const FIRST = "0000-01-01", LAST = "9999-12-31";
const day = (x: unknown) => (typeof x === "string" && x ? x.slice(0, 10) : null);
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Runs that show returns up to their last day, statistics and order book studies included: a rule can be built from them. */
const SHOWS_RETURNS = new Set(["backtest", "code", "code_grid", "time_profile", "series_stats", "order_book", "relationship", "window_study", "chat_read"]);

export type StoredRun = { dataset: unknown; summary: unknown; grid?: unknown };
/** `rule` is the template, "code" for a rule in code, or null for a study with no rule. `cut` marks days up to a split. */
type Shown = { instrument: string; rule: string | null; first: string; last: string; cut?: boolean };

const seriesOf = (series: string) => { const [market, symbol = ""] = series.split("/"); return underlying({ market, symbol }); };

/** The days a stored run showed. An unknown start or end counts as every day on that side. Looks the out of sample log holds are left to it. */
export function shownBy(r: StoredRun): Shown[] {
  const d = (r.dataset ?? {}) as { market?: string; symbol?: string; from?: string; start?: string; to?: string; end?: string; is_end?: string; ideas?: string[]; request?: { is_end?: string; template?: string; code?: string } };
  const s = (r.summary ?? {}) as { kind?: string; in_sample?: unknown; status?: string };
  const first = day(d.from ?? d.start) ?? FIRST;
  // A bulk run searches every session up to its own is_end, and lists its series under ideas.
  if (s.kind === "bulk") {
    if (s.status === "failed_to_start") return [];
    const asked = (r.grid as { ideas?: { start?: string; template?: string }[] } | null | undefined)?.ideas ?? [];
    return (d.ideas ?? []).map((k, i) => ({ instrument: seriesOf(k), rule: asked[i]?.template ?? null, first: day(asked[i]?.start) ?? FIRST, last: day(d.is_end) ?? LAST }));
  }
  const at = { instrument: underlying({ market: d.market ?? "", symbol: d.symbol ?? "" }), rule: d.request?.template ?? (d.request?.code ? "code" : null), first };
  // Gated tests read every session up to their own is_end. Their final exam is in the out of sample log.
  if (s.kind === "checks" || s.kind === "events") return d.is_end ? [{ ...at, last: day(d.is_end)! }] : [];
  // A validation, ML run or profile was built on every session up to its cutoff. The log has what came after that.
  const cut = day(d.is_end ?? d.request?.is_end);
  if (cut) return [{ ...at, last: cut, cut: true }];
  if (!SHOWS_RETURNS.has(s.kind ?? "") || s.in_sample) return [];
  return [{ ...at, last: day(d.to ?? d.end) ?? LAST }];
}

export type Seen = Shown & { what: string; runId?: string; source?: string; note?: string | null; when?: string };

type Run = StoredRun & { id: string; label: string; note?: string | null; createdAt: Date };
type Look = { series: string; oosFirst: Date; oosLast: Date; label: string; rule?: string | null; createdAt: Date };

/** One list of who saw which days: site runs, looks at held back days (final exams among them) and studies run outside the site. */
export function seenList(runs: Run[], looks: Look[], studies: Study[]): Seen[] {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return [
    ...runs.flatMap((r) => shownBy(r).map((s) => ({ ...s, what: r.label, runId: r.id, note: r.note, when: iso(r.createdAt) }))),
    ...looks.map((l) => ({ instrument: seriesOf(l.series), rule: l.rule ?? "code", first: iso(l.oosFirst), last: iso(l.oosLast), what: l.label, when: iso(l.createdAt) })),
    ...studies.map((s) => ({ instrument: seriesOf(s.series), rule: null, first: s.first, last: s.last, what: s.what, source: s.source })),
  ];
}

export type Idea = { market: string; symbol: string; rule: string };

/**
 * What a showing means for an idea. On its own instrument any showing counts. On an index that moves with it, the same
 * kind of rule counts too, and a rule written in code may be the same kind, so the user is asked. A study has no rule.
 */
export function counts(s: Seen, idea: Idea): "seen" | "ask" | null {
  const own = underlying(idea);
  if (s.instrument === own || (s.instrument === "nse/*" && isShare(idea))) return "seen";
  if (!s.rule || !sameMove(idea).some((t) => underlying(t) === s.instrument)) return null;
  if (s.rule === "code" || idea.rule === "code") return "ask";
  return s.rule === idea.rule ? "seen" : null;
}

export type Span = { first: string; last: string };

/** The stretches from `from` to `to` that no span covers. */
export function unseen(from: string, to: string, seen: Span[]): Span[] {
  const out: Span[] = [];
  let at = from;
  for (const s of [...seen].sort((a, b) => a.first.localeCompare(b.first))) {
    if (s.last < at) continue;
    if (s.first > to) break;
    if (s.first > at) out.push({ first: at, last: shift(s.first, -1) });
    if (s.last >= to) return out;
    at = shift(s.last, 1);
  }
  if (at <= to) out.push({ first: at, last: to });
  return out;
}

/**
 * What touched the days from `from` on, for an idea: the showings that count, the ones to ask about, and what is left.
 * `shown` holds the days already seen on the instrument itself. Looking at those again costs nobody a fair exam, while days
 * that only a related index showed are still fresh for another kind of rule.
 */
export function daysLeft(all: Seen[], idea: Idea, from: string, to: string, different: boolean) {
  const late = all.filter((s) => s.last >= from && s.first <= to);
  const seen = late.filter((s) => counts(s, idea) === "seen"), ask = late.filter((s) => counts(s, idea) === "ask");
  const own = seen.filter((s) => s.instrument === underlying(idea) || s.instrument === "nse/*");
  return { seen, ask, own, left: unseen(from, to, different ? seen : [...seen, ...ask]), shown: unseen(from, to, unseen(from, to, own)) };
}

/**
 * What the days from `from` on already showed on shares, for an exam of this kind of rule on stocks nobody has opened.
 * `same`: this kind has been shown on shares. `ask`: a rule in code was, and may be the same kind. `index`: this kind was
 * shown on an index, which moves with the stocks. `fresh`: the names of `pool` that no rule, study or exam has opened.
 */
export function stocksLeft(all: Seen[], rule: string, pool: string[], drawn: string[], from: string, to: string) {
  const late = all.filter((s) => s.last >= from && s.first <= to), symbol = (s: Seen) => s.instrument.split("/")[1];
  const shares = late.filter((s) => isShare({ market: s.instrument.split("/")[0], symbol: symbol(s) }));
  const opened = new Set([...drawn, ...shares.map(symbol)]);
  return {
    same: shares.filter((s) => s.rule === rule), ask: shares.filter((s) => s.rule === "code"),
    index: late.filter((s) => s.rule === rule && sameMove({ market: s.instrument.split("/")[0], symbol: symbol(s) }).length > 1),
    fresh: opened.has("*") ? [] : pool.filter((s) => !opened.has(s)),
  };
}

const phi = (z: number) => {
  // Zelen and Severo 26.2.17, error below 0.0000001.
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - tail : tail;
};

/** How often, in %, an idea with this true yearly Sharpe passes an exam of `days` trading days. Luck passes 5%. */
export const passOdds = (sharpe: number, days: number, daysPerYear = 252) => phi(sharpe * Math.sqrt(days / daysPerYear) - 1.6448536) * 100;

/** Fewer trading days than this say nothing about an edge, whatever they show. The market comparison uses the same floor. */
export const MIN_EXAM_DAYS = 30;
/** Lengths offered for an exam on days that have not happened yet, in months. */
export const WAITS = [3, 6, 12, 18] as const;
export const waitDays = (months: number, daysPerYear = 252) => Math.round((months / 12) * daysPerYear);
