"use client";

import { useEffect, useState, type FormEvent } from "react";
import { studyOrderBook } from "@/app/cryptoActions";
import type { BookCell, OrderBookStudy } from "@/lib/engine";
import { ErrorNote, SectionHead } from "./ui";

const FIRST = "2023-01-01", MAX_DAYS = 120;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const sign = (v: number | null | undefined, d: number) => (v == null ? "n/a" : `${v > 0 ? "+" : ""}${v.toFixed(d)}`);
const next = (m: number) => (m < 60 ? `Next ${m} min` : `Next ${m / 60} h`);

export function BookStudy() {
  const [form, setForm] = useState({ symbol: "BTCUSDT", start: "", end: "" });
  const [latest, setLatest] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [r, setR] = useState<OrderBookStudy | null>(null);
  // Binance publishes a day some hours after it ends, so start two days back.
  useEffect(() => { setLatest(daysAgo(1)); setForm((f) => ({ ...f, start: daysAgo(61), end: daysAgo(2) })); }, []);

  async function run(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const got = await studyOrderBook({ ...form, symbol: form.symbol.trim().toUpperCase() });
      if (got.ok) setR(got.data);
      else setError(got.error);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const bands = [...new Set(r?.rows.map((x) => x.band_pct))], horizons = [...new Set(r?.rows.map((x) => x.horizon_minutes))];
  const cell = (b: number, h: number) => r!.rows.find((x) => x.band_pct === b && x.horizon_minutes === h)!;
  const passed = r?.rows.filter((x) => x.passes) ?? [];
  const steady = passed.filter((x) => x.first_half != null && x.second_half != null && Math.sign(x.first_half) === Math.sign(x.corr!) && Math.sign(x.second_half) === Math.sign(x.corr!));

  return (
    <section className="panel min-w-0 space-y-4">
      <SectionHead title="Test the lean over months of history">
        Free history has the total size within 0.2% to 5% of the price, about every 30 seconds since 2023, for perpetuals. Single price levels are only free live.
      </SectionHead>
      <form className="flex flex-wrap items-end gap-3" onSubmit={run}>
        <label className="field">Perpetual<input className="input w-36" value={form.symbol} required autoCapitalize="characters" spellCheck={false} onChange={(e) => setForm({ ...form, symbol: e.target.value })} /></label>
        <label className="field">First day<input className="input" type="date" required min={FIRST} max={form.end || latest} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></label>
        <label className="field">Last day<input className="input" type="date" required min={form.start || FIRST} max={latest} value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></label>
        <button className="btn-primary" disabled={busy}>{busy ? "Reading Binance history" : "Run the test"}</button>
        <span className="hint pb-2">Up to {MAX_DAYS} days at a time, UTC.</span>
      </form>
      {error && <ErrorNote>{error}</ErrorNote>}
      {r && (
        <>
          <p className="text-body">
            {passed.length === 0
              ? `Nothing passes. Across ${r.tests} tests, no link between the lean and the next move is stronger than luck can produce.`
              : `${passed.length} of ${r.tests} tests pass, and ${steady.length} of those point the same way in both halves of the period. That is before spread, fees and funding, so it is a lead to follow, not a strategy.`}
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Lean measured within</th>{horizons.map((h) => <th key={h} className="!text-right">{next(h)}</th>)}</tr></thead>
              <tbody>
                {bands.map((b) => (
                  <tr key={b}>
                    <td>{b}% of the price</td>
                    {horizons.map((h) => <Reading key={h} c={cell(b, h)} />)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="hint list-disc space-y-1 pl-5">
            <li>Top number: rank correlation of the lean with the return after it. Bright means |t| of {r.strict_t?.toFixed(2)} or more, the level that allows for {r.tests} tests at once. Minus means the price tended to go against the heavier side.</li>
            <li>bps: average return after the most bid heavy fifth minus after the most ask heavy fifth, before any cost.</li>
            <li>{r.symbol}, {r.start} to {r.end}, {r.samples.toLocaleString("en-US")} samples 5 minutes apart. {r.missing_days.length ? `Binance has no file for ${r.missing_days.join(", ")}.` : "No missing days."} Saved in your research ledger.</li>
          </ul>
          <details>
            <summary className="cursor-pointer text-label text-dim">All numbers</summary>
            <div className="table-scroll mt-2 max-h-96 overflow-auto rounded-[var(--r-pane)] border border-line">
              <table className="table">
                <thead>
                  <tr>{["Within", "Next", "Samples", "Separate", "Corr", "t", "First half", "Second half", "Most asks", "2", "3", "4", "Most bids"].map((h) => <th key={h} className="!text-right">{h}</th>)}</tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={`${x.band_pct}/${x.horizon_minutes}`}>
                      <td className="num">{x.band_pct}%</td><td className="num">{x.horizon_minutes}m</td><td className="num">{x.n}</td><td className="num">{x.independent}</td>
                      <td className="num">{sign(x.corr, 3)}</td><td className="num">{sign(x.t, 1)}</td><td className="num">{sign(x.first_half, 3)}</td><td className="num">{sign(x.second_half, 3)}</td>
                      {[0, 1, 2, 3, 4].map((i) => <td key={i} className="num">{sign(x.fifths_bps?.[i], 1)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hint mt-2">The last five columns are the average return in bps after each fifth of the lean. &ldquo;Separate&rdquo; counts samples whose returns do not overlap; t uses only those.</p>
          </details>
        </>
      )}
    </section>
  );
}

function Reading({ c }: { c: BookCell }) {
  if (c.corr == null) return <td className="num text-mute">{c.independent < 30 ? `${c.independent} of 30 separate` : "No variation"}</td>;
  const gap = c.fifths_bps?.[4] != null && c.fifths_bps[0] != null ? c.fifths_bps[4] - c.fifths_bps[0] : null;
  return (
    <td className="num">
      <span className={c.passes ? "font-semibold text-text" : "text-mute"}>{sign(c.corr, 3)}</span>
      <span className="block text-caption text-mute">t {sign(c.t, 1)} · {sign(gap, 1)} bps</span>
    </td>
  );
}
