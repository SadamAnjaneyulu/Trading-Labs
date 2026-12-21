import type { EngineFingerprint } from "./engine";
type Version = { engine: string; sha256: string };
export type PerformanceChart = {
  points: { label: string; equity: number; drawdown: number; rolling: number | null; sharpe: number | null; volatility: number | null }[];
  days: number; start: string; net: number; worst: number; cost: number; months: Record<string, number>;
  var: number; es: number; histogram: { low: number; high: number; count: number }[];
  version: Version; skipped: number;
};
export type RegimePoint = { label: string; price: number; efficiency: number; regime: string; volatility: number; change: number };
export type RegimeChart = { points: RegimePoint[]; latest: RegimePoint; days: number; fingerprint: EngineFingerprint };
export type Grid = { x: number[]; y: number[]; z: (number | null)[][] };
export type Surface = Grid & { flags: { days: number; strike: number; iv: number; offset: number }[]; version: Version };
type Level = { price: number; qty: number; cumulative: number };
export type Depth = { bids: Level[]; asks: Level[]; imbalance: number; spread: number; microprice: number; version: Version };
export type Comparison = {
  start: string; end: string; days: number; n: number; seed: number; version: Version;
  runs: { name: string; horizon: number; rows: {
    name: string; units: number; active: number; probability: number; low: number; high: number; breach: number; median: number | null; curve: number[];
  }[] }[];
};
export type Factors = {
  points: { label: string; ic: number | null; rank: number | null; rolling: number | null; turnover: number | null; spread: number | null }[];
  decay: { horizon: number; n: number; ic: number | null; rank: number | null }[];
  assets: number; valid: number; net: number; groups: number[]; version: Version;
};
