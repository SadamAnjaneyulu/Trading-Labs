import type { Holdings, OptionExpiry, StoredSeries } from "./engine";

/** The Data page groups what is stored by index, then by kind. Names follow docs/GROWW_HISTORY.md: NIFTY_FUT_2026-01-27. */
export const INDICES: Record<string, string> = {
  NIFTY: "Nifty 50", BANKNIFTY: "Bank Nifty", SENSEX: "Sensex", FINNIFTY: "Fin Nifty", MIDCPNIFTY: "Midcap Nifty", BANKEX: "Bankex",
};
/** An instrument written market/symbol, by the name people use for it. */
export const instrumentName = (key: string) => { const [market, symbol = ""] = key.split("/"); return symbol === "*" ? "All NSE stocks" : market === "nse" || market === "bse" ? INDICES[symbol] ?? symbol : symbol; };
const INDIA = ["nse", "bse"];

export type SeriesKind = { id: string; label: string; series: StoredSeries[]; expiries?: never };
export type OptionKind = { id: "options"; label: string; expiries: OptionExpiry[]; series?: never };
export type HoldingKind = SeriesKind | OptionKind;
export type HoldingGroup = { id: string; name: string; summary: string; bytes: number; kinds: HoldingKind[] };

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A dated contract (NIFTY_FUT_2026-01-27) or a continuous future (NIFTYFUT), else null. */
export function parseFuture(symbol: string): { underlying: string; expiry: string | null } | null {
  const m = /^(.+?)_?FUT(?:_(\d{4}-\d{2}-\d{2}))?$/.exec(symbol);
  return m ? { underlying: m[1], expiry: m[2] ?? null } : null;
}

/** Newest expiry first; a continuous future, which has no expiry, comes before them. */
const byExpiry = (a: StoredSeries, b: StoredSeries) =>
  (parseFuture(b.symbol)?.expiry ?? "9").localeCompare(parseFuture(a.symbol)?.expiry ?? "9") || a.symbol.localeCompare(b.symbol);

export function groupHoldings({ series, options }: Pick<Holdings, "series" | "options">): HoldingGroup[] {
  const index = new Map<string, { spot: StoredSeries[]; futures: StoredSeries[]; expiries: OptionExpiry[] }>();
  const at = (u: string) => index.get(u) ?? index.set(u, { spot: [], futures: [], expiries: [] }).get(u)!;
  const stocks: StoredSeries[] = [];
  const stockFutures: StoredSeries[] = [];
  const other = new Map<string, StoredSeries[]>();
  for (const s of series) {
    const future = parseFuture(s.symbol);
    if (!INDIA.includes(s.market)) other.set(s.market, [...(other.get(s.market) ?? []), s]);
    else if (s.symbol in INDICES) at(s.symbol).spot.push(s);
    else if (future && future.underlying in INDICES) at(future.underlying).futures.push(s);
    else (future?.expiry ? stockFutures : stocks).push(s);
  }
  for (const o of options) at(o.underlying).expiries.push(o);

  const size = (x: { bytes?: number }[]) => x.reduce((a, b) => a + (b.bytes ?? 0), 0);
  const order = Object.keys(INDICES);
  const rank = (u: string) => (order.includes(u) ? order.indexOf(u) : order.length);
  const groups: HoldingGroup[] = [...index].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([u, x]) => {
    const kinds: HoldingKind[] = [];
    if (x.spot.length) kinds.push({ id: "index", label: u in INDICES ? "Index" : "Underlying", series: x.spot });
    if (x.futures.length) kinds.push({ id: "futures", label: "Futures", series: x.futures.sort(byExpiry) });
    if (x.expiries.length) kinds.push({ id: "options", label: "Options", expiries: x.expiries.sort((a, b) => b.expiry.localeCompare(a.expiry)) });
    return {
      id: `index:${u}`, name: INDICES[u] ?? u, kinds, bytes: size(x.spot) + size(x.futures) + size(x.expiries),
      summary: [x.spot.length && "index", x.futures.length && count(x.futures.length, "future"), x.expiries.length && count(x.expiries.length, "option expiry", "option expiries")].filter(Boolean).join(", "),
    };
  });
  if (stocks.length || stockFutures.length) {
    const kinds: HoldingKind[] = [];
    if (stocks.length) kinds.push({ id: "stocks", label: "Stocks", series: stocks });
    if (stockFutures.length) kinds.push({ id: "futures", label: "Stock futures", series: stockFutures.sort(byExpiry) });
    const names = new Set(stocks.map((s) => `${s.market}/${s.symbol}`)).size;
    groups.push({ id: "stocks", name: "Stocks", kinds, bytes: size(stocks) + size(stockFutures),
      summary: [names && count(names, "stock"), stockFutures.length && count(stockFutures.length, "future")].filter(Boolean).join(", ") });
  }
  for (const [market, list] of [...other].sort(([a], [b]) => a.localeCompare(b)))
    groups.push({ id: `market:${market}`, name: market.toUpperCase(), kinds: [{ id: "series", label: "Series", series: list }], bytes: size(list), summary: count(list.length, "series", "series") });
  return groups;
}
