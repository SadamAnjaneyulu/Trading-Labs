/** Statistics of one combination's trade list, for get_run_trades. Pure, unit tested. */
export type ListedTrade = { entry_ts: string; exit_ts: string; session?: string; side: string; entry: number; exit: number; reason: string; pnl: number; mae?: number; mfe?: number };

const median = (x: number[]) => {
  if (!x.length) return null;
  const s = [...x].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (x: number[]) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : null);
const r2 = (v: number | null) => (v == null ? null : Math.round(v * 100) / 100);

export function tradeStats(t: ListedTrade[]) {
  let win = 0, loss = 0, bestWin = 0, bestLoss = 0;
  for (const x of t) {
    if (x.pnl > 0) { win++; loss = 0; } else { loss++; win = 0; }
    bestWin = Math.max(bestWin, win);
    bestLoss = Math.max(bestLoss, loss);
  }
  const mins = t.map((x) => (Date.parse(x.exit_ts) - Date.parse(x.entry_ts)) / 60_000).filter(Number.isFinite);
  const mae = t.map((x) => x.mae).filter((v): v is number => typeof v === "number");
  const mfe = t.map((x) => x.mfe).filter((v): v is number => typeof v === "number");
  const byYear: Record<string, { trades: number; net_pnl: number; win_rate: number }> = {};
  for (const x of t) {
    const y = x.exit_ts.slice(0, 4);
    const b = (byYear[y] ??= { trades: 0, net_pnl: 0, win_rate: 0 });
    b.trades++;
    b.net_pnl += x.pnl;
    if (x.pnl > 0) b.win_rate++;
  }
  for (const b of Object.values(byYear)) {
    b.win_rate = Math.round((1000 * b.win_rate) / b.trades) / 10;
    b.net_pnl = Math.round(b.net_pnl * 100) / 100;
  }
  const reasons: Record<string, number> = {};
  for (const x of t) reasons[x.reason] = (reasons[x.reason] ?? 0) + 1;
  return {
    trades: t.length,
    longest_win_streak: bestWin,
    longest_loss_streak: bestLoss,
    mean_minutes_held: r2(mean(mins)),
    median_minutes_held: r2(median(mins)),
    mean_mae: r2(mean(mae)), worst_mae: mae.length ? Math.min(...mae) : null,
    mean_mfe: r2(mean(mfe)), best_mfe: mfe.length ? Math.max(...mfe) : null,
    exit_reasons: reasons,
    by_year: byYear,
  };
}
