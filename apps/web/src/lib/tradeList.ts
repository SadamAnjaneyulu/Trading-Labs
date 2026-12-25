import type { ListedTrade } from "@/lib/research/tradeStats";

/** The clock the trades are shown on: the run's own session hours, else the exchange's. */
export function tradeZone(market: string, hours?: string): string {
  return hours?.trim().split(/\s+/)[1] ?? (market === "cme" ? "America/New_York" : market === "nse" || market === "bse" ? "Asia/Kolkata" : "UTC");
}

/** "2021-12-28 09:50" on that clock. */
export function clockOn(ts: string, zone: string): string {
  return new Date(ts).toLocaleString("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Whether the rebuilt trades are the ones the run stored: each exit and result where it kept them, else the totals. */
export function sameTrades(stored: { exit_ts: string; pnl: number }[] | undefined, rebuilt: ListedTrade[]): boolean | null {
  if (!stored?.length) return null;
  return stored.length === rebuilt.length && stored.every((s, i) => Date.parse(s.exit_ts) === Date.parse(rebuilt[i].exit_ts) && Math.abs(s.pnl - rebuilt[i].pnl) < 0.011);
}

const ENDED: Record<string, string> = { stop: "stop", target: "target", signal: "signal", time: "time limit", session_end: "session end", data_end: "end of data" };
export const ended = (reason: string) => ENDED[reason] ?? reason;

export function tradesCsv(trades: ListedTrade[], zone: string): string {
  const head = `number,side,entry time (${zone}),entry price,exit time (${zone}),exit price,ended by,profit after costs,entry time (UTC),exit time (UTC)`;
  return [head, ...trades.map((t, i) => [i + 1, t.side, clockOn(t.entry_ts, zone), t.entry, clockOn(t.exit_ts, zone), t.exit, ended(t.reason), t.pnl, t.entry_ts, t.exit_ts].join(","))].join("\n") + "\n";
}
