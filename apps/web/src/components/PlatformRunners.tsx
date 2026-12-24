"use client";

import { useState, useTransition } from "react";
import { chooseStrategy, forgetRunner, runOnPlatform, stopOnPlatform } from "@/app/platformActions";
import type { Status } from "@/lib/platform";
import { ErrorNote } from "./ui";

export type RunnerView = {
  id: string; name: string; platform: string; account: string; instrument: string;
  label: string; running: boolean; connected: boolean; seen: string | null; status: Status;
};
export type Choice = { runId: string; version: number; label: string };

const PLATFORM: Record<string, string> = { ninjatrader: "NinjaTrader", topstepx: "TopstepX", quantower: "Quantower", mt5: "MetaTrader 5" };

function stateLine(r: RunnerView): { text: string; tone: string } {
  if (!r.connected) return { text: r.seen ? `Not connected. Last heard from ${r.seen}.` : "Not connected.", tone: "text-caution" };
  const s = r.status;
  if (s.state === "halted") return { text: `Stopped itself: ${s.detail}`, tone: "text-loss" };
  if (s.state === "error") return { text: s.detail, tone: "text-loss" };
  if (s.state === "running") return { text: s.detail ? `Running. ${s.detail}` : `Running ${s.strategy}`, tone: "text-gain" };
  if (s.state === "stopping") return { text: "Stopping", tone: "text-caution" };
  if (s.state === "starting") return { text: "Starting", tone: "text-dim" };
  return { text: r.running ? "Run sent, waiting for the computer" : "Connected, not running", tone: "text-dim" };
}

export function PlatformRunners({ runners, choices }: { runners: RunnerView[]; choices: Choice[] }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const press = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn().catch(() => ({ ok: false as const, error: "The app did not answer. Try again." }));
      setError(r.ok ? null : r.error);
    });
  return (
    <div className="space-y-4">
      {error && <ErrorNote>{error}</ErrorNote>}
      {runners.map((r) => {
        const line = stateLine(r);
        const s = r.status;
        return (
          <section key={r.id} className="panel">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h3 className="text-[17px] font-semibold">
                {PLATFORM[r.platform] ?? r.platform} {r.account}, {r.instrument}
              </h3>
              <p className={line.tone}>{line.text}</p>
            </div>
            <p className="mt-1 text-[14.5px] text-dim">
              {s.contracts} contract{s.contracts === 1 ? "" : "s"} per trade, daily loss limit {s.daily_loss}. Set on that computer.
              {r.connected && s.state === "running" && ` Position ${s.position}. Today ${s.day_pnl ?? "not reported"}.`}
            </p>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="field max-w-full">
                Strategy from a stored test
                <select
                  className="input w-[34rem] max-w-full"
                  disabled={pending || r.running || !s.run_from_site}
                  value=""
                  onChange={(e) => {
                    const c = choices[Number(e.target.value)];
                    if (c) press(() => chooseStrategy(r.id, c.runId, c.version));
                  }}
                >
                  <option value="">{r.label || (choices.length ? "Choose a test" : "No stored US futures test can run yet")}</option>
                  {choices.map((c, i) => <option key={`${c.runId}-${c.version}`} value={i}>{c.label}</option>)}
                </select>
              </label>
              <button type="button" className="btn" disabled={pending || r.running || !r.connected || !s.run_from_site || !r.label} onClick={() => press(() => runOnPlatform(r.id))}>
                Run
              </button>
              <button type="button" className="btn-ghost" disabled={pending} onClick={() => press(() => stopOnPlatform(r.id))}>
                Stop and flatten
              </button>
              {!r.running && !r.connected && (
                <button type="button" className="btn-ghost" disabled={pending} onClick={() => press(() => forgetRunner(r.id))}>
                  Remove
                </button>
              )}
            </div>
            {!s.run_from_site && <p className="hint mt-2">Starting from the site is off on that computer. You can still stop it here.</p>}
            {s.fills.length > 0 && (
              <div className="table-wrap mt-3">
                <table className="table">
                  <thead>
                    <tr><th>Time (IST)</th><th>Order</th><th>Side</th><th className="text-right">Size</th><th className="text-right">Fill</th><th className="text-right">Backtest assumes</th></tr>
                  </thead>
                  <tbody>
                    {[...s.fills].reverse().map((f, i) => (
                      <tr key={i}>
                        <td className="text-dim">{new Date(f.ts / 1000).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</td>
                        <td>{f.role}</td>
                        <td>{f.side > 0 ? "Buy" : "Sell"}</td>
                        <td className="num">{f.qty}</td>
                        <td className="num">{f.price}</td>
                        <td className="num">{f.model ?? "n/a"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
