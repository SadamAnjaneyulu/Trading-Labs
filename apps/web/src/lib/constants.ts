export const MARKETS = [
  "Indian options",
  "Indian equity",
  "US futures prop",
  "US equity",
  "Crypto",
  "Commodity prop",
] as const;

export const STAGES = [
  { id: "idea", name: "Idea", desc: "Hypothesis and mechanism written down" },
  { id: "research", name: "Research", desc: "Mass search on development data" },
  { id: "develop", name: "Develop", desc: "Diagnose, structural fixes, freeze rules" },
  { id: "validate", name: "Validate", desc: "Frozen: null test, DSR, PBO, walk forward, costs" },
  { id: "oos", name: "Locked OOS", desc: "One look at untouched data" },
  { id: "paper", name: "Paper", desc: "Forward observation, no edits" },
  { id: "live", name: "Live", desc: "Deployed on a prop or own account" },
  { id: "killed", name: "Killed", desc: "Failed a gate or decayed; kept for the record" },
] as const;

export type StageId = (typeof STAGES)[number]["id"];
export const STAGE_IDS = STAGES.map((s) => s.id) as [StageId, ...StageId[]];
export const stageName = (id: string) => STAGES.find((s) => s.id === id)?.name ?? id;

/** The seven desk metrics shown everywhere, in this order. */
export const DESK_METRICS = [
  { key: "trades", label: "Total trades", dp: 0, unit: "" },
  { key: "win", label: "Win rate", dp: 1, unit: "%" },
  { key: "pf", label: "Profit factor", dp: 2, unit: "" },
  { key: "sharpe", label: "Sharpe", dp: 2, unit: "" },
  { key: "ret", label: "Return", dp: 1, unit: "%" },
  { key: "dd", label: "Max drawdown", dp: 1, unit: "%" },
  { key: "tpd", label: "Trades per day", dp: 2, unit: "" },
] as const;

export type DeskKey = (typeof DESK_METRICS)[number]["key"];
export type DeskMetrics = Partial<Record<DeskKey, number | null>> & { since?: string; pfInfinite?: boolean };

export const GATES = [
  { key: "dsr", label: "DSR at least", field: "dsr", dir: "min" },
  { key: "pbo", label: "PBO at most", field: "pbo", dir: "max" },
  { key: "wfe", label: "Walk forward efficiency at least", field: "wfe", dir: "min" },
  { key: "null", label: "Null percentile at least (%)", field: "null", dir: "min" },
  { key: "top5", label: "Top 5 trades share at most (%)", field: "top5", dir: "max" },
] as const;

export type GateKey = (typeof GATES)[number]["key"];
export type GateThresholds = Partial<Record<GateKey, number | null>>;

/** Starting placeholders only. Each user sets their own thresholds on the Gates page. */
export const DEFAULT_GATES: GateThresholds = { dsr: 0.95, pbo: 0.2, wfe: 0.5, null: 95, top5: 50 };

export type Validation = {
  trials?: number | null;
  dsr?: number | null;
  pbo?: number | null;
  wfe?: number | null;
  null?: number | null;
  top5?: number | null;
  cost?: "" | "pass" | "fail";
  cross?: "" | "na" | "pass" | "fail";
  oos?: "" | "untouched" | "contaminated" | "fail";
  /** Where each computed value came from: a run id, or "import" for an imported trade list. */
  from?: Record<string, string>;
};
