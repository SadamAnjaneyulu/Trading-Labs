/** Shared by the Brokers page and the server. Nothing here is secret and nothing here can place an order. */

export const BROKER_IDS = ["zerodha", "upstox", "dhan", "groww", "icici"] as const;
export type BrokerId = (typeof BROKER_IDS)[number];
export const BROKER_NAMES: Record<BrokerId, string> = { zerodha: "Zerodha", upstox: "Upstox", dhan: "Dhan", groww: "Groww", icici: "ICICI Direct" };
export const isBroker = (value: unknown): value is BrokerId => (BROKER_IDS as readonly unknown[]).includes(value);

/** The long lived app credentials a user saves. Dhan needs none; ICICI works for live data without the secret. */
export type Keys = { key?: string; secret?: string; totp?: boolean };
/** Today's login. `apiSession` is ICICI's one day value, `token` what the broker's calls carry. */
export type Session = { token: string; apiSession?: string; clientId?: string; dataPlan?: boolean };

export type Holding = { symbol: string; exchange: string; product: string; quantity: number; average: number | null; last: number | null; pnl: number | null };
export type Position = { symbol: string; exchange: string; product: string; quantity: number; average: number | null; last: number | null; pnl: number | null };
export type Fund = { label: string; value: number };
/** One order from the broker's order book, which the brokers keep for the day. Reading only. */
export type Order = {
  id: string; symbol: string; exchange: string; product: string;
  side: "Buy" | "Sell" | "";
  type: string;
  quantity: number; filled: number;
  /** The price asked for, null for a market order. */
  price: number | null;
  /** The average price it filled at, null when nothing filled. */
  average: number | null;
  /** The broker's own word for where the order stands. */
  status: string;
  /** "YYYY-MM-DD HH:MM:SS" in Indian time, or the broker's own text when it cannot be read. */
  at: string;
  /** Why it was rejected or cancelled, when the broker says. */
  note: string;
};
/** A part that is null could not be read, which is not the same as an empty one. */
export type Portfolio = { holdings: Holding[] | null; positions: Position[] | null; funds: Fund[] | null; orders: Order[] | null; notes: string[] };

export type BrokerStatus = {
  id: BrokerId;
  saved: boolean;
  masked: string;
  account: string;
  /** When today's login ends, or null when the user has to log in again. */
  loggedInUntil: string | null;
  hasSecret: boolean;
  /** True when the site renews this login by itself, so the user need not come back each day. */
  renews?: boolean;
  /** When the broker last accepted this login. */
  checkedAt?: string | null;
  /** Why the last automatic renewal failed. */
  problem?: string;
};
