"use client";

import { useState } from "react";

export const money = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const count = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 4 });
export const clock = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

export const amount = (value: number | null) => (value === null ? "–" : money.format(value));
export const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-gain" : "text-loss");
export const signed = (value: number | null) => (value === null ? "–" : (value > 0 ? "+" : "") + money.format(value));

/** A profit or loss that lights up when it moves. */
export function Signed({ value, className = "" }: { value: number | null; className?: string }) {
  const [seen, setSeen] = useState({ value, move: "" });
  if (seen.value !== value) {
    setSeen({ value, move: seen.value === null || value === null ? "" : value > seen.value ? "tick-up" : "tick-down" });
  }
  return <span key={String(value)} className={`figure rounded-[4px] ${tone(value)} ${seen.move} ${className}`}>{signed(value)}</span>;
}
