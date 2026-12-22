export const SOURCES = ["Generic CSV", "Groww", "ICICI Direct", "Zerodha", "NinjaTrader", "Tradovate", "Rithmic", "ProjectX"] as const;
export type Currency = "INR" | "USD";
export const currencyFor = (market: string): Currency => market.startsWith("Indian ") ? "INR" : "USD";
export const cash = (currency: Currency, amount: number | null | undefined) => amount == null ? "n/a" :
  amount.toLocaleString(currency === "INR" ? "en-IN" : "en-US", { style: "currency", currency, maximumFractionDigits: 2, minimumFractionDigits: 0 });

export type DeskSource = {
  id: string; name: string; market: string; stage: string; instrument: string; daysPerYear: number;
  forwardSnapshot: { source: string; mode: string; count: number; updatedAt: Date } | null;
};
export type Health = "normal" | "warning" | "critical";
type Benchmark = { low: number; median: number; high: number; actual: number | null; rank: number | null };
export type Monitor = {
  training: number; through: string; start: string; observed: number; net: number; depth: number; worst: number;
  warning: number; critical: number; status: Health; changes: number; paths: number; draws: number; seed: number;
  events: { trade: number; day: string; status: Health; depth: number }[];
  curve: { day: string; value: number; bands: number[] }[];
  windows: { n: number; pnl: Benchmark; drawdown: Benchmark }[];
};
export type Allocation = {
  start: string; end: string; days: number; volatility: number; worst: number; correlation: number[][];
  rows: { share: number; volatility: number; units: number; used: number }[];
};
