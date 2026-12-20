export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const num = (v: unknown, dp = 2) => (isNum(v) ? v.toFixed(dp) : "n/a");
export const pct = (v: unknown, dp = 1) => (isNum(v) ? `${v.toFixed(dp)}%` : "n/a");
export const pct01 = (v: unknown, dp = 1) => (isNum(v) ? `${(v * 100).toFixed(dp)}%` : "n/a");
export const money = (v: unknown) => (isNum(v) ? `$${Math.round(v).toLocaleString("en-US")}` : "n/a");

/** Profit factor with the engine's infinite flag (no losing trades). */
export const pf = (v: unknown, infinite?: boolean) => (infinite ? "∞" : num(v));
