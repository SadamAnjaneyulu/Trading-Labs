/** The all stocks test, as engine/universe.py writes it. Pure, shared by the server and the cards. */
export type UniverseMetrics = {
  total_trades: number; win_rate: number | null; profit_factor: number | null; sharpe: number | null;
  return_pct: number | null; max_drawdown_pct: number | null; trades_per_day: number | null;
  profit_factor_infinite: boolean; dsr: number | null; before_costs_return_pct: number | null; avg_trade_pct: number | null;
  stocks: number; stocks_up?: number;
};
type Split = { in_sample: UniverseMetrics | null; out_of_sample: UniverseMetrics | null };
export type UniverseRow = { symbol: string; sector: string; first: string; last: string; skipped_days: number } & Split;
export type UniverseHead = {
  /** The held back numbers are left out until the user opens them. */
  closed?: boolean;
  kind: "universe"; run_id: string; first: string; cut: string; end: string;
  rule: { bar_minutes: number; range_minutes: number; direction: string; target_r: number; fee_pct: number; slippage_pct: number; intrabar: string };
  sector_source: string; stored_stocks: number; n_trials: number; pooled: Split; sectors: ({ sector: string } & Split)[];
  exit_reasons: Record<string, number>; ambiguous_bars: number; skipped_days: number; failed: { symbol: string; error: string }[];
};
/** What the chat and the run page show while it runs and after. */
export type UniverseView = { kind: "universe"; id: string; state?: string; rereads?: boolean; head?: UniverseHead; rows?: UniverseRow[] };

export const ALL_STOCKS = /^(all|\*|all[ _-]?stocks?)$/i;

export const SURVIVORS_NOTE = "Only companies still listed are stored, so delisted losers are missing and these results look better than real trading would have.";

export function universeSummary(h: UniverseHead, rereads: boolean): string {
  const n = (v: number | null | undefined, d = 2) => (v == null ? "n/a" : v.toFixed(d));
  const line = (m: UniverseMetrics | null) =>
    m ? `trades ${m.total_trades}, win ${n(m.win_rate, 1)}%, PF ${m.profit_factor_infinite ? "inf" : n(m.profit_factor)}, Sharpe ${n(m.sharpe)}, return ${n(m.return_pct)}% (before costs ${n(m.before_costs_return_pct)}%), max DD ${n(m.max_drawdown_pct)}%, ${n(m.trades_per_day, 1)}/day, ${m.stocks_up ?? 0} of ${m.stocks} stocks made money` : "no data";
  return [
    `All stocks test ${h.run_id}: ${h.stored_stocks} stored stocks. In sample ${h.first} to the day before ${h.cut}; held back ${h.cut} to ${h.end}.`,
    `All stocks, in sample: ${line(h.pooled.in_sample)}. Deflated Sharpe ${n(h.pooled.in_sample?.dsr, 3)} with ${h.n_trials} tries.`,
    h.closed ? "Held back results are closed. Only the user can open them, on the run page." : `All stocks, held back: ${line(h.pooled.out_of_sample)}.${rereads ? " CONTAMINATED: an earlier test already showed some of these days, so they are not independent evidence." : ""}`,
    ...h.sectors.map((s) => `${s.sector}: IS ${n(s.in_sample?.return_pct)}% PF ${n(s.in_sample?.profit_factor)}${h.closed ? "" : `; held back ${n(s.out_of_sample?.return_pct)}% PF ${n(s.out_of_sample?.profit_factor)}`}`),
    SURVIVORS_NOTE,
    `Return is the average stock's total, equal amount per trade, not compounded. The full tables are on the run page.`,
  ].join("\n");
}
