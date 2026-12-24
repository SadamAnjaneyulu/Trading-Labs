"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PROVIDER_NAMES, type Provider } from "@/lib/agentProviders";
import type { Stats } from "@/lib/modelCases";

type Result = { name: string; passed?: boolean; text: string };
type Answer = { passed?: boolean; did?: string; error?: string; waitMs?: number };

/** What each model has done in the last 7 days, and a button that runs the fixed test questions on it. */
export function ModelPanel({ providers, stats, cases }: { providers: Provider[]; stats: Stats[]; cases: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Provider | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [note, setNote] = useState("");

  async function run(provider: Provider) {
    setBusy(provider);
    setResults([]);
    for (let index = 0; index < cases.length; index++) {
      setNote(`${PROVIDER_NAMES[provider]}: question ${index + 1} of ${cases.length}`);
      let answer: Answer = {};
      for (let tries = 0; tries < 4; tries++) {
        answer = await fetch("/api/model-test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, index }) })
          .then((r) => r.json() as Promise<Answer>)
          .catch(() => ({ error: "the site did not answer" }));
        if (answer.waitMs === undefined || answer.waitMs > 65_000) break;
        setNote(`Waiting ${Math.ceil(answer.waitMs / 1000)} seconds for the free limit`);
        await new Promise((done) => setTimeout(done, answer.waitMs! + 500));
      }
      const text = answer.did ?? answer.error ?? "no free allowance left today";
      setResults((all) => [...all, { name: cases[index], passed: answer.passed, text }]);
      // Today's allowance is gone or the key is wrong: the rest would fail the same way.
      if (answer.passed === undefined && (answer.waitMs !== undefined || /key|allowance/.test(text))) break;
    }
    setNote("");
    setBusy(null);
    router.refresh();
  }

  return (
    <section className="panel lg:col-span-2">
      <h2 className="panel-title">Agent models</h2>
      <p className="mb-4 leading-relaxed text-dim">
        Tried in this order. Counts cover the last 7 days. A test asks {cases.length} fixed questions, runs no backtest and uses some of the free allowance.
        Gemini&apos;s free plan lets Google read what is sent and use it to improve its products.
      </p>
      {providers.length === 0 ? (
        <p>No model key is set.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-dim">
                {["Model", "Calls", "Failed", "Median time", "Tokens", "Test", "Last failure", ""].map((h) => <th key={h} className="py-1 pr-4 font-normal">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {providers.map((p) => {
                const s = stats.find((x) => x.provider === p);
                return (
                  <tr key={p} className="border-t border-line">
                    <td className="py-2 pr-4">{PROVIDER_NAMES[p]}</td>
                    <td className="pr-4">{s?.calls ?? 0}</td>
                    <td className="pr-4">{s?.failed ?? 0}</td>
                    <td className="pr-4">{s?.medianMs ? `${(s.medianMs / 1000).toFixed(1)} s` : "none"}</td>
                    <td className="pr-4">{(s?.tokens ?? 0).toLocaleString("en-IN")}</td>
                    <td className="pr-4">{s?.tested ? `${s.passed} of ${s.tested}` : "not run"}</td>
                    <td className="pr-4 text-dim">{s?.lastFailure ?? "none"}</td>
                    <td><button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void run(p)}>{busy === p ? "Testing" : "Test"}</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {note && <p className="mt-3 text-dim" role="status">{note}</p>}
      {results.length > 0 && (
        <ul className="mt-3 space-y-1">
          {results.map((r) => (
            <li key={r.name}>
              <span className={r.passed === undefined ? "text-dim" : r.passed ? "text-gain" : "text-loss"}>{r.passed === undefined ? "Not scored" : r.passed ? "Pass" : "Fail"}</span>
              {" "}{r.name} <span className="break-all text-dim">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
