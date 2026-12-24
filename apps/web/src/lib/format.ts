export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export const num = (v: unknown, dp = 2) => (isNum(v) ? v.toFixed(dp) : "n/a");
export const pct = (v: unknown, dp = 1) => (isNum(v) ? `${v.toFixed(dp)}%` : "n/a");
export const pct01 = (v: unknown, dp = 1) => (isNum(v) ? `${(v * 100).toFixed(dp)}%` : "n/a");
export const money = (v: unknown) => (isNum(v) ? `$${Math.round(v).toLocaleString("en-US")}` : "n/a");

/** How far the alpha stands clear of luck. Past 2 is about 95 in 100, for one try only. */
export const alphaNote = (f?: { alpha_t?: number | null } | null) => !isNum(f?.alpha_t) ? "Not measured"
  : `t ${num(f.alpha_t, 1)}: ${f.alpha_t >= 2 ? "clear of luck on one try" : f.alpha_t <= -2 ? "reliably negative" : "could be luck"}`;

/** Profit factor with the engine's infinite flag (no losing trades). */
export const pf = (v: unknown, infinite?: boolean) => (infinite ? "∞" : num(v));

/** 2024-11-18 as 18 Nov 2024. */
export const niceDay = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
