/** Parameter grids for AI written code. Pure, unit tested. */
type Scalar = string | number | boolean;

export const MAX_CODE_COMBOS = 200;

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
