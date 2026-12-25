/**
 * Reads one rule for one account size out of the tables on a firm's page, and decides when a new value may
 * replace the one in the catalog. Nothing is guessed: a value counts only when every matching cell agrees,
 * and a rule only changes after the same spot was first read with the catalog's own value.
 */
export type Field = "target" | "max_drawdown" | "daily_loss_limit" | "consistency_pct" | "min_days" | "minis" | "eval_fee";

export type Table = { before: string; rows: string[][] };

export type Lookup = {
  size: number; label: RegExp;
  column?: RegExp; // the size's column header must also match this (the plan's name)
  row?: RegExp; // for one row per size: the whole row must also match this
  before?: RegExp; // only tables whose preceding text ends like this
};

const KIND: Record<Field, "money" | "pct" | "days" | "count"> = {
  target: "money", max_drawdown: "money", daily_loss_limit: "money", eval_fee: "money", consistency_pct: "pct", min_days: "days", minis: "count",
};

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ").replace(/&#36;|&dollar;/g, "$").replace(/&#37;|&percnt;/g, "%").replace(/&amp;/g, "&")
    .replace(/[\u200b\u2066\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function tables(html: string): Table[] {
  const clean = html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ");
  return [...clean.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((m) => ({
    before: text(clean.slice(Math.max(0, m.index - 600), m.index)).slice(-120),
    rows: [...m[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => [...r[0].matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => text(c[1]!))),
  }));
}

/** The account size a cell names: "$50K", "Rapid $50,000", "Builder Plan - 50k". */
export function sizeOf(cell: string): number | null {
  const m = cell.match(/\$\s?(\d{2,3}),000\b/) ?? cell.match(/\b(\d{2,3})\s?k\b/i);
  return m ? Number(m[1]) * 1000 : null;
}

export function valueOf(cell: string, field: Field): number | null {
  const kind = KIND[field];
  if (/^\s*none\b/i.test(cell)) return kind === "money" && field !== "daily_loss_limit" ? null : 0;
  const m =
    kind === "money" ? cell.match(/\$\s?([\d,]+(?:\.\d+)?)/)
    : kind === "pct" ? cell.match(/(\d+(?:\.\d+)?)\s?%/)
    : kind === "days" ? cell.match(/^\s*(\d+)(?:\s?(?:trading )?days?)?\b/i)
    : cell.match(/\b(\d+)\s?(?:minis?\b|contracts?\b)/i);
  const n = m ? Number(m[1]!.replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** The one value the page gives, or null when it gives none or more than one. */
export function readValue(all: Table[], q: Lookup, field: Field): number | null {
  const found = new Set<number>();
  const add = (cell: string | undefined) => { const v = cell == null ? null : valueOf(cell, field); if (v != null) found.add(v); };
  for (const t of all) {
    if (q.before && !q.before.test(t.before)) continue;
    const [head, ...body] = t.rows;
    if (!head) continue;
    // sizes across the top, one rule per row
    const cols = head.flatMap((h, i) => (i > 0 && sizeOf(h) === q.size && (!q.column || q.column.test(h)) ? [i] : []));
    if (cols.length) {
      for (const row of body) if (row.length === head.length && q.label.test(row[0]!)) for (const i of cols) add(row[i]);
      continue;
    }
    // one row per size, rules across the top
    if (q.column) continue;
    const wanted = head.flatMap((h, i) => (q.label.test(h) ? [i] : []));
    for (const row of body) {
      if (row.length !== head.length || !row.slice(0, 2).some((c) => sizeOf(c) === q.size)) continue;
      if (q.row && !q.row.test(row.join(" "))) continue;
      for (const i of wanted) add(row[i]);
    }
  }
  return found.size === 1 ? [...found][0]! : null;
}

export type Reading = {
  base: number; // the catalog value this spot was proven to hold
  value: number | null; // what now replaces it, or null
  pending: number | null; pendingSince: Date | null; changedAt: Date | null;
};

const CONFIRM_MS = 20 * 3600_000; // a new value must be seen again on a later day

/** A new value far from the old one is more likely a misread than a rule change. */
export function plausible(field: Field, from: number, to: number): boolean {
  if (field === "consistency_pct") return to >= 0 && to <= 100 && (from === 0 || to === 0 || Math.abs(to - from) <= 30);
  if (field === "min_days") return Number.isInteger(to) && to >= 0 && to <= 30;
  if (field === "minis" && !Number.isInteger(to)) return false;
  if (field === "daily_loss_limit" && (from === 0 || to === 0)) return to >= 0 && to <= 20000;
  return from > 0 && to >= from * 0.5 && to <= from * 2;
}

/** The next state for one rule of one account, given what was just read. null: nothing is known about it. */
export function decide(field: Field, prev: Reading | null, read: number | null, catalog: number, now: Date): Reading | null {
  const state = prev && prev.base === catalog ? prev : null; // a hand update to the catalog starts over
  if (read === null) return state && { ...state, pending: null, pendingSince: null };
  const settled = { pending: null, pendingSince: null };
  if (read === catalog) return { base: catalog, value: null, ...settled, changedAt: state?.value != null ? now : null };
  if (!state) return null;
  if (read === (state.value ?? state.base) || !plausible(field, state.value ?? state.base, read)) return { ...state, ...settled };
  if (state.pending === read && state.pendingSince && now.getTime() - state.pendingSince.getTime() >= CONFIRM_MS)
    return { base: state.base, value: read, ...settled, changedAt: now };
  return { ...state, pending: read, pendingSince: state.pending === read ? state.pendingSince : now };
}
