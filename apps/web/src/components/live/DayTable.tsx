"use client";

import Link from "next/link";
import { useState } from "react";
import type { Day, DayRow } from "@/lib/live/types";
import { ErrorNote, Note } from "../ui";

const whole = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const signed = (v: number, digits = 0) => `${v > 0 ? "+" : ""}${v.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

/** Each column: its value at a reading, and how its change since 9:20 is written. */
const COLUMNS: { head: string; value: (r: DayRow) => number | null; show: (v: number) => string; change: (d: number) => string }[] = [
  { head: "Price", value: (r) => r.spot, show: whole, change: (d) => signed(d) },
  { head: "Future minus price", value: (r) => r.premium, show: (v) => signed(v), change: (d) => signed(d) },
  { head: "ATM volatility", value: (r) => (r.atm == null ? null : 100 * r.atm), show: (v) => `${v.toFixed(2)}%`, change: (d) => signed(d, 2) },
  { head: "Skew", value: (r) => (r.skew == null ? null : 100 * r.skew), show: (v) => `${v.toFixed(1)}%`, change: (d) => signed(d, 1) },
];

export function DayRows({ day }: { day: Day }) {
  const first = day.rows.find((r) => r.time === "09:20");
  return (
    <div className="table-wrap max-h-[420px] overflow-auto">
      <table className="table">
        <thead><tr><th>Time</th>{COLUMNS.map((c) => <th key={c.head} className="text-right">{c.head}</th>)}
          <th className="text-right">Call open interest since 9:20</th><th className="text-right">Put open interest since 9:20</th></tr></thead>
        <tbody>
          {day.rows.map((row) => (
            <tr key={row.time}>
              <td className="num">{row.time}</td>
              {COLUMNS.map((c) => {
                const value = c.value(row), from = first ? c.value(first) : null;
                return <td key={c.head} className="num text-right">
                  {value == null ? "—" : c.show(value)}
                  {value != null && from != null && row !== first && <span className="ml-1 text-xs text-mute">{c.change(value - from)}</span>}
                </td>;
              })}
              <td className="num text-right">{row.call_oi == null ? "—" : signed(row.call_oi)}</td>
              <td className="num text-right">{row.put_oi == null ? "—" : signed(row.put_oi)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Read from ICICI's history only when asked for, because one table costs most of a minute's calls. */
export function DayTable({ symbol, rate }: { symbol: string; rate: number }) {
  const [day, setDay] = useState<Day | null>(null);
  const [error, setError] = useState<{ message: string; login?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`/api/live/day?${new URLSearchParams({ code: symbol, rate: String(rate) })}`, { cache: "no-store" });
      const body = await res.json().catch(() => null);
      if (res.ok) setDay(body);
      else setError({ message: body?.error ?? "The desk did not answer.", login: body?.login });
    } catch {
      setError({ message: "The desk did not answer." });
    } finally {
      setBusy(false);
    }
  }

  const days = day?.rows.find((r) => r.days.length)?.days;
  return (
    <section className="panel min-w-0 space-y-3" aria-label="Through the day">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto font-semibold">{symbol} through the day{day && <span className="ml-2 text-xs font-normal text-dim">{day.day}</span>}</h3>
        <button type="button" className="btn" onClick={load} disabled={busy}>{busy ? "Loading…" : day ? "Load again" : "Load the day"}</button>
      </div>
      {error && <ErrorNote>{error.message}{error.login && <> <Link className="underline" href="/app/brokers">Open Brokers</Link></>}</ErrorNote>}
      {day ? <DayRows day={day} /> : <p className="hint">Price, futures premium, volatility, skew and open interest at 9:20, 9:30 and every 15 minutes after, from ICICI’s 1 minute history. It needs your ICICI login and nothing running while the page is closed.</p>}
      {day && <Note>This describes the day. None of these columns has been shown to predict the next move here. The small number beside a figure is its change since 9:20
        (volatility in points, skew in percentage points). Skew is 25 delta put minus 25 delta call volatility, as a share of at the money volatility, read at 7 days
        {days && <> from the {day.expiries.join(" and ")} {days.length > 1 ? "expiries" : "expiry"}</>}. A reading uses the last trade in the 5 minutes before it; “—” means there was none.
        Open interest is summed over the strikes read for the {day.expiries[0]} expiry. {day.contracts} ICICI calls used{day.left_out > 0 && <>; {day.left_out} far strikes were left out to stay within its limit</>}.</Note>}
    </section>
  );
}
