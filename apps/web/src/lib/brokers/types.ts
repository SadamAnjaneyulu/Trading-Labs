/** Shared by the Brokers page and the server. Nothing here is secret and nothing here can place an order. */

export const BROKER_IDS = ["zerodha", "upstox", "dhan", "groww", "icici"] as const;
export type BrokerId = (typeof BROKER_IDS)[number];
export const isBroker = (value: unknown): value is BrokerId => (BROKER_IDS as readonly unknown[]).includes(value);

/** The long lived app credentials a user saves. Dhan needs none; ICICI works for live data without the secret. */
export type Keys = { key?: string; secret?: string; totp?: boolean };
/** Today's login. `apiSession` is ICICI's one day value, `token` what the broker's calls carry. */
export type Session = { token: string; apiSession?: string; clientId?: string; dataPlan?: boolean };

export type Holding = { symbol: string; exchange: string; product: string; quantity: number; average: number | null; last: number | null; pnl: number | null };
export type Position = { symbol: string; exchange: string; product: string; quantity: number; average: number | null; last: number | null; pnl: number | null };
export type Fund = { label: string; value: number };
/** A part that is null could not be read, which is not the same as an empty one. */
export type Portfolio = { holdings: Holding[] | null; positions: Position[] | null; funds: Fund[] | null; notes: string[] };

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
