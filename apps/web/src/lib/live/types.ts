/** The live options page: what a feed collects and what the engine answers. Nothing here places orders. */

/** [bid price, bid size, ask price, ask size], best first. */
export type Level = [number, number, number, number];
export type Right = "C" | "P";
export type Quote = {
  strike: number;
  right: Right;
  bid?: number;
  ask?: number;
  bid_size?: number;
  ask_size?: number;
  ltp?: number;
  oi?: number;
  /** Change in open interest since the previous close, and that close. ICICI derivatives only. */
  oi_change?: number;
  prev?: number;
  volume?: number;
  /** Shares only: all quantity waiting to buy and to sell. */
  total_buy?: number;
  total_sell?: number;
  depth?: Level[];
};
/** `expiry` is the exact moment with a time zone. */
export type Slice = { expiry: string; quotes: Quote[] };
export type Chain = { at: string; slices: Slice[] };

export type HestonParams = { v0: number; kappa: number; theta: number; xi: number; rho: number };

export type Side = Omit<Quote, "strike" | "right" | "depth"> & {
  mid: number | null;
  iv: number | null;
  /** Implied volatility at the previous close. */
  iv_prev?: number | null;
  delta?: number;
  gamma?: number;
  theta?: number;
  vega?: number;
  imbalance?: number | null;
  levels?: number;
};
export type ModelAt = {
  price: number | null;
  iv: number | null;
  mispricing?: number | null;
  beyond_spread?: boolean;
  iv_points?: number | null;
};
export type Row = { strike: number; iv: number | null; otm: Right; call: Side | null; put: Side | null; model?: ModelAt };
export type AnalyzedSlice = {
  expiry: string;
  T: number;
  forward: number;
  forward_strikes: number;
  atm_iv: number | null;
  rows: Row[];
  fitted?: boolean;
};
export type HestonFit = {
  params: HestonParams;
  rmse_vol_points: number;
  quotes: number;
  expiries: number;
  iterations: number;
  at_bound: string[];
  feller: boolean;
};
export type Analysis = {
  at: string;
  rate: number;
  slices: AnalyzedSlice[];
  skipped: { expiry: string; why: string }[];
  heston: HestonFit | null;
  heston_skipped: string | null;
};

export type Distribution = {
  percentiles: Record<string, number>;
  histogram: number[];
  above: number[];
  value: number[];
  value_error: number[];
};
export type Forecast = {
  garch: {
    alpha: number; beta: number; persistence: number; next_vol: number; long_run_vol: number; returns: number;
  };
  days_left: number;
  T: number;
  vol_to_expiry: number;
  strikes: number[];
  edges: number[];
  paths: number;
  seed: number;
  models: { garch: Distribution; heston?: Distribution };
};

export type ForecastRequest = {
  closes: number[];
  days_per_year: 252 | 365;
  now: string;
  expiry: string;
  forward: number;
  rate: number;
  strikes: number[];
  heston?: HestonParams;
};

/** Daily closes of the underlying, completed days only. */
export type Closes = { closes: number[]; first: string; last: string; source: string };
