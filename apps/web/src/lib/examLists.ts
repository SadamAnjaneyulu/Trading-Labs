/**
 * Trade lists from passed final exams: days the rule never saw while it was built. Pure, unit tested, safe in the browser.
 */

export type ExamTrade = { session: string; entry: string; exit: string; pnl: number; mae: number | null; mfe: number | null };

/** The earliest closing time among the firms (Topstep, MyFundedFutures, FundedNext), Chicago time. */
export const EARLIEST_CLOSE = "15:10";
/** The end of the CME index futures day, Chicago time: where a test with no hours closes its positions. */
const MARKET_CLOSE = "16:00";
const FUTURES = /^(cme|cbot|nymex|comex)$/i;
/** The prop firm accounts trade futures, so only these exams are offered to them. */
export const isFutures = (market: string): boolean => FUTURES.test(market);

/** An exam's trades at one contract, so Prop sim can multiply by any number. */
export function perContract(rows: ExamTrade[], contracts: number): ExamTrade[] {
  const per = (x: number | null) => (x === null ? null : x / contracts);
  return rows.map((r) => ({ ...r, pnl: r.pnl / contracts, mae: per(r.mae), mfe: per(r.mfe) }));
}

/** The list the engine reads. Open loss and profit go in only when every trade has both. */
export function examCsv(rows: ExamTrade[]): string {
  const open = rows.every((r) => r.mae !== null && r.mfe !== null);
  return rows.map((r) => (open ? `${r.session},${r.pnl},${r.mae},${r.mfe}` : `${r.session},${r.pnl}`)).join("\n");
}

export type Days = { first: string; last: string };

/** The days every span covers, or null when there are none. */
export function sharedDays(spans: Days[]): Days | null {
  const first = spans.map((s) => s.first).sort().at(-1)!;
  const last = spans.map((s) => s.last).sort()[0]!;
  return first <= last ? { first, last } : null;
}

/** Weekdays from one date to another, both counted. Exchange holidays are not taken out. */
export function tradingDaysBetween(first: string, last: string): number {
  let n = 0;
  for (let at = Date.parse(`${first}T00:00:00Z`); at <= Date.parse(`${last}T00:00:00Z`); at += 86_400_000) {
    const day = new Date(at).getUTCDay();
    if (day !== 0 && day !== 6) n++;
  }
  return n;
}

const CHICAGO = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "2025-03-04T15:09" in Chicago for an instant. */
function chicago(ms: number): string {
  const p = Object.fromEntries(CHICAGO.formatToParts(ms).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/**
 * Trades still open after `flatBy` (Chicago) on the trading day they were opened in. A new day starts at 17:00.
 * `exit` is the time the exit bar opened, so the bar's length is added: the price used may be its close.
 */
export function openAfter(rows: ExamTrade[], flatBy: string, barMinutes: number): number {
  return rows.filter((r) => {
    const entry = chicago(Date.parse(r.entry)), [date, time] = entry.split("T") as [string, string];
    const day = time >= "17:00" ? new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : date;
    return chicago(Date.parse(r.exit) + barMinutes * 60_000) > `${day}T${flatBy}`;
  }).length;
}

/** "09:30-16:00 America/New_York" ends at 15:00 in Chicago. Null when the zone is not one of the two US ones. */
function closesAt(hours: string): string | null {
  const m = /^\d{2}:\d{2}-(\d{2}):(\d{2}) (\S+)$/.exec(hours);
  if (!m) return null;
  const shift = m[3] === "America/Chicago" ? 0 : m[3] === "America/New_York" ? 1 : null;
  return shift === null ? null : `${String(Number(m[1]) - shift).padStart(2, "0")}:${m[2]}`;
}

/** How late a futures rule can hold, when that is later than some firm allows: a time, "overnight", or null when it is fine. */
export function holdsPast(series: { market: string; hours?: string | null }, params: Record<string, unknown>): string | null {
  if (!isFutures(series.market)) return null;
  if (params.intraday === false) return "overnight";
  const until = series.hours ? closesAt(series.hours) ?? MARKET_CLOSE : MARKET_CLOSE;
  return until > EARLIEST_CLOSE ? until : null;
}

/** "15:10" as "3:10 PM". */
export const clockTime = (hhmm: string): string => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export const microSize = (symbol: string): number => (/^(MES|MNQ|MYM|M2K|MGC)/i.test(symbol) ? 0.1 : 1);
