/** Mean of each window of `size` values with a 95% band (mean ± 1.96 standard errors). Starts at the first full window. */
export function rollingMean(values: number[], size: number): { mean: number[]; low: number[]; high: number[] } {
  const mean: number[] = [], low: number[] = [], high: number[] = [];
  for (let end = size; size > 1 && end <= values.length; end++) {
    const part = values.slice(end - size, end);
    const m = part.reduce((a, b) => a + b, 0) / size;
    const half = 1.96 * Math.sqrt(part.reduce((a, b) => a + (b - m) ** 2, 0) / (size - 1) / size);
    mean.push(m);
    low.push(m - half);
    high.push(m + half);
  }
  return { mean, low, high };
}
