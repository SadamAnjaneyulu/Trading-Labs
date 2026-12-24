"use client";

import { useSyncExternalStore } from "react";

/** The newest price of an index, as ICICI sent it on the option stream. */
export type Tick = { price: number; at: number };

const ticks = new Map<string, Tick>();
const listeners = new Set<() => void>();

export function publishTick(code: string, tick: Tick) {
  ticks.set(code, tick);
  for (const listen of listeners) listen();
}

const subscribe = (listen: () => void) => { listeners.add(listen); return () => { listeners.delete(listen); }; };

export function useIndexTick(code: string): Tick | undefined {
  return useSyncExternalStore(subscribe, () => ticks.get(code), () => undefined);
}
