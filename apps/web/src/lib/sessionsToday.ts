/** Regular trading hours of a few markets, laid on one India day. Pure. Holidays are not known here. */

const DAY = 86_400_000;

/** The UTC instant of a wall clock time in a time zone. */
export function zoned(date: string, hh: number, mm: number, tz: string): number {
  const guess = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hh, mm);
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return guess - (shown - guess);
}

const ymd = (at: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

type Market = { name: string; open: (from: number, to: number) => [number, number][] };

/** Every local day touching [from, to) in a zone, as YYYY-MM-DD. */
function localDays(from: number, to: number, tz: string): string[] {
  const out = new Set<string>();
  for (let t = from - DAY; t <= to + DAY; t += DAY / 2) out.add(ymd(t, tz));
  return [...out];
}

function daily(tz: string, oh: number, om: number, ch: number, cm: number, days: number[]): Market["open"] {
  return (from, to) => localDays(from, to, tz).filter((d) => days.includes(weekday(d)))
    .map((d) => [zoned(d, oh, om, tz), zoned(d, ch, cm, tz)] as [number, number]);
}

/** CME Globex equity index futures: Sunday to Friday, 17:00 to 16:00 Chicago the next day. */
const globex: Market["open"] = (from, to) => localDays(from, to, "America/Chicago").filter((d) => [0, 1, 2, 3, 4].includes(weekday(d)))
  .map((d) => [zoned(d, 17, 0, "America/Chicago"), zoned(d, 16, 0, "America/Chicago") + DAY] as [number, number]);

export const MARKETS: Market[] = [
  { name: "NSE cash and F&O", open: daily("Asia/Kolkata", 9, 15, 15, 30, [1, 2, 3, 4, 5]) },
  { name: "CME Globex", open: globex },
  { name: "US cash", open: daily("America/New_York", 9, 30, 16, 0, [1, 2, 3, 4, 5]) },
  { name: "Crypto", open: (from, to) => [[from, to]] },
];

/** Each market's open spans on the India day holding `now`, as fractions of that day, and where now sits. */
export function sessionsToday(now: number) {
  const date = ymd(now, "Asia/Kolkata"), from = zoned(date, 0, 0, "Asia/Kolkata"), to = from + DAY;
  const rows = MARKETS.map((m) => {
    const spans = m.open(from, to).map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as const).filter(([a, b]) => b > a)
      .map(([a, b]) => ({ left: (a - from) / DAY, width: (b - a) / DAY }));
    const live = m.open(from - DAY, to + DAY).some(([a, b]) => now >= a && now < b);
    return { name: m.name, spans, live };
  });
  return { date, now: (now - from) / DAY, rows };
}
