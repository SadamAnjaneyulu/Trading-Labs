/** Parameter grids for AI written code. Pure, unit tested. */
type Scalar = string | number | boolean;

export const MAX_CODE_COMBOS = 200;

/** Bulk run combinations tested on one series, from the ledger's stored grids. Runs that never started do not count. */
export function bulkCombinations(runs: { grid: unknown; summary: unknown }[], series: { market: string; symbol: string; timeframe: string }) {
  let combinations = 0, count = 0;
  for (const r of runs) {
    if ((r.summary as { status?: string } | null)?.status === "failed_to_start") continue;
    const ideas = (r.grid as { ideas?: { market: string; symbol: string; timeframe: string; params: Record<string, unknown> }[] } | null)?.ideas ?? [];
    const mine = ideas.filter((i) => i.market === series.market && i.symbol === series.symbol && i.timeframe === series.timeframe);
    if (!mine.length) continue;
    count++;
    combinations += mine.reduce((n, i) => n + gridSize(i.params), 0);
  }
  return { combinations, runs: count };
}

/** Combinations a template grid expands to: the product of its list lengths. */
export function gridSize(params: Record<string, unknown>): number {
  return Object.values(params).reduce<number>((n, v) => n * (Array.isArray(v) ? Math.max(1, v.length) : 1), 1);
}

/**
 * Every combination of a grid, in grid order (the last key changes fastest, as in the engine's templates).
 * The grid must name exactly the keys the code declares in PARAMS: nothing is defaulted and nothing extra is passed.
 */
export function expandCodeGrid(grid: Record<string, Scalar | Scalar[]>, declared: string[]): Record<string, Scalar>[] {
  const keys = Object.keys(grid);
  const missing = declared.filter((k) => !keys.includes(k));
  const extra = keys.filter((k) => !declared.includes(k));
  if (missing.length) throw new Error(`params is missing ${missing.join(", ")}, which the code declares in PARAMS.`);
  if (extra.length) throw new Error(`params has ${extra.join(", ")}, which the code does not declare in PARAMS.`);
  const values = keys.map((k) => {
    const v = grid[k];
    const list = Array.isArray(v) ? v : [v];
    if (!list.length) throw new Error(`${k} has an empty list.`);
    return list;
  });
  const n = values.reduce((a, v) => a * v.length, 1);
  if (n > MAX_CODE_COMBOS) throw new Error(`${n} combinations; the limit for code is ${MAX_CODE_COMBOS}. Split the grid.`);
  let combos: Record<string, Scalar>[] = [{}];
  keys.forEach((k, i) => {
    combos = combos.flatMap((c) => values[i].map((v) => ({ ...c, [k]: v })));
  });
  return combos;
}
