/**
 * The Time windows page: buy or sell over every time window of the day, by weekday. The engine's fixed code
 * (engine/window_study.py) answers; no model is involved. Pure, so the form, the action and the tests share it.
 */
import { z } from "zod";

export const STUDY_MARKETS = { ES: "cme", NQ: "cme", NIFTY: "nse", BANKNIFTY: "nse", SENSEX: "bse" } as const;
export type StudySymbol = keyof typeof STUDY_MARKETS;
export const INSTRUMENTS = { future: "Future", index: "The index (no costs)", call: "At the money call", put: "At the money put", call_put: "Call and put together" } as const;
export type Instrument = keyof typeof INSTRUMENTS;
export const DAYS = ["All days", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] as const;

export const isUs = (symbol: StudySymbol) => STUDY_MARKETS[symbol] === "cme";
export const instrumentsFor = (symbol: StudySymbol): Instrument[] => (isUs(symbol) ? ["future"] : ["index", "call", "put", "call_put"]);
export const hoursFor = (symbol: StudySymbol) => (isUs(symbol) ? { first: "09:30", last: "16:00", zone: "New York" } : { first: "09:15", last: "15:30", zone: "India" });

const clock = z.string().regex(/^\d{2}:\d{2}$/, "Give a time like 09:30");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date");
export const studyRequest = z
  .object({
    symbol: z.enum(Object.keys(STUDY_MARKETS) as [StudySymbol, ...StudySymbol[]]),
    instrument: z.enum(Object.keys(INSTRUMENTS) as [Instrument, ...Instrument[]]),
    side: z.enum(["buy", "sell"]),
    step: z.number().int().min(1).max(390),
    first: clock, last: clock, start: day, end: day,
  })
  .strict()
  .refine((r) => instrumentsFor(r.symbol).includes(r.instrument), { message: "That market is not traded that way", path: ["instrument"] });
export type StudyRequest = z.infer<typeof studyRequest>;

export type StudyRow = {
  day: (typeof DAYS)[number]; window: string; trades: number; trades_per_day: number | null;
  win: number | null; pf: number | null; sharpe: number | null; return: number | null; max_dd: number | null;
  gross_win: number | null; gross_pf: number | null; gross_sharpe: number | null; gross_return: number | null; gross_max_dd: number | null;
};
export type StudyResult = { what: string; notes: string[]; first_day: string; last_day: string; sessions: number; rows: StudyRow[] };

/** The stored run's name. It starts "Time windows:", which the runs list uses to offer no edit. */
export const studyLabel = (r: StudyRequest) =>
  `Time windows: ${r.side} ${r.symbol}${r.instrument === "future" ? "" : ` ${INSTRUMENTS[r.instrument].toLowerCase()}`}, ${r.step} min, ${r.start} to ${r.end}`;

/** Every window and weekday with a trade is something a rule could be built from, so each counts as a try. */
export const tries = (rows: StudyRow[]) => rows.filter((r) => r.trades > 0).length;

export type SortKey = "window" | "trades" | "trades_per_day" | "win" | "pf" | "sharpe" | "return" | "max_dd";

/** One weekday's rows in window order, or best first on a figure (smallest drawdown first). Missing figures go last. */
export function shownRows(rows: StudyRow[], on: string, sort: SortKey, beforeCosts: boolean): StudyRow[] {
  const of = (r: StudyRow) => (sort === "window" ? null : ((beforeCosts && sort !== "trades" && sort !== "trades_per_day" ? r[`gross_${sort}`] : r[sort]) ?? null));
  const list = rows.filter((r) => r.day === on);
  if (sort === "window") return list.sort((a, b) => a.window.localeCompare(b.window));
  const dir = sort === "max_dd" ? 1 : -1;
  return list.sort((a, b) => {
    const x = of(a), y = of(b);
    return x === null || y === null ? Number(x === null) - Number(y === null) : dir * (x - y);
  });
}

/** Every row, after and before costs. */
export function studyCsv(rows: StudyRow[]): string {
  const cols = ["day", "window", "trades", "trades_per_day", "win", "pf", "sharpe", "return", "max_dd", "gross_win", "gross_pf", "gross_sharpe", "gross_return", "gross_max_dd"] as const;
  const names = ["Day", "Window", "Total Trades", "Trades per Day", "Win Rate %", "Profit Factor", "Sharpe", "Return %", "Max Drawdown %", "Win Rate % before costs", "Profit Factor before costs", "Sharpe before costs", "Return % before costs", "Max Drawdown % before costs"];
  return [names.join(","), ...rows.map((r) => cols.map((c) => r[c] ?? "").join(","))].join("\n");
}
