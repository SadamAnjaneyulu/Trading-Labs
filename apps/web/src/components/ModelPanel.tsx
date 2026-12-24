"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { PROVIDER_NAMES, type Provider } from "@/lib/agentProviders";
import type { Stats } from "@/lib/modelCases";

const RUNS = 3;

type Result = { name: string; passed?: boolean; text: string };
type Answer = { passed?: boolean; did?: string; error?: string; waitMs?: number };

/** What each model has done in the last 7 days, and a button that runs the fixed test questions on it. */
export function ModelPanel({ providers, stats, cases }: { providers: Provider[]; stats: Stats[]; cases: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Provider | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [note, setNote] = useState("");
  const [taught, setTaught] = useState(false);

  async function run(provider: Provider) {
    const settled = stats.find((s) => s.provider === provider)?.[taught ? "taught" : "plain"].need ?? {};
    // Cases already settled in the last 7 days are not asked again, unless all of them are.
    const need = cases.map((name) => settled[name] ?? RUNS);
    const fresh = need.every((n) => n === 0);
    setBusy(provider);
    setResults([]);
    let stopped = "", slow = 0;
    cases: for (let index = 0; index < cases.length; index++) for (let time = 0; time < (fresh ? RUNS : need[index]); time++) {
      setNote(`${PROVIDER_NAMES[provider]}: request ${index + 1} of ${cases.length}, run ${time + 1}`);
      let answer: Answer = {};
      for (let tries = 0; tries < 4; tries++) {
        answer = await fetch("/api/model-test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, index, taught }) })
          .then((r) => r.json() as Promise<Answer>)
          .catch(() => ({ error: "the site did not answer" }));
        if (answer.waitMs === undefined || answer.waitMs > 65_000) break;
        setNote(`Waiting ${Math.ceil(answer.waitMs / 1000)} seconds for the free limit`);
        await new Promise((done) => setTimeout(done, answer.waitMs! + 500));
      }
      const text = answer.did ?? answer.error ?? "has no free allowance left today";
      setResults((all) => [...all, { name: cases[index], passed: answer.passed, text }]);
      // One slow answer is left unscored. Two in a row, no allowance, a wrong key or an overload: the rest would fail the same way.
      slow = answer.passed === undefined && /in time/.test(text) ? slow + 1 : 0;
      if (slow > 1 || answer.passed === undefined && (answer.waitMs !== undefined || /key|allowance|quota|overloaded/.test(text))) {
        stopped = `Stopped: ${PROVIDER_NAMES[provider]} ${text}. Results so far are kept. Press Test later to carry on.`;
        break cases;
      }
      // One fail settles a case.
      if (answer.passed === false) break;
    }
    setNote(stopped);
    setBusy(null);
    router.refresh();
  }

  return (
    <section className="panel lg:col-span-2">
      <h2 className="panel-title">Agent models</h2>
      <p className="mb-4 leading-relaxed text-dim">
        Tried in this order. Counts cover the last 7 days. A test asks {cases.length} fixed questions, follows the model past look ups, gives it the one reminder the agent gives, and judges the card you would see. A question passes only if it is right {RUNS} times out of {RUNS}.
        It runs no backtest and uses at least {cases.length * RUNS} calls when all pass. Groq and Gemini Flash allow fewer than that a day, and a test there leaves less for the agent.
        Press Test again another day to carry on.
        Gemini&apos;s free plan lets Google read what is sent and use it to improve its products.
      </p>
      <label className="mb-3 flex items-center gap-2 text-dim">
        <input type="checkbox" checked={taught} disabled={busy !== null} onChange={(e) => setTaught(e.target.checked)} />
        Test with my lessons, to compare the two scores
      </label>
      {providers.length === 0 ? (
        <p>No model key is set.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-dim">
                {["Model", "Calls", "Failed", "Median time", "Tokens", "Test", "With lessons", "Last failure", ""].map((h) => <th key={h} className="py-1 pr-4 font-normal">{h}</th>)}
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
                    {(["plain", "taught"] as const).map((k) => <td key={k} className="pr-4">{s?.[k].tested ? `${s[k].passed} of ${s[k].tested}` : "not run"}</td>)}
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
          {results.map((r, i) => (
            <li key={i}>
              <span className={r.passed === undefined ? "text-dim" : r.passed ? "text-gain" : "text-loss"}>{r.passed === undefined ? "Not scored" : r.passed ? "Pass" : "Fail"}</span>
              {" "}{r.name} <span className="break-all text-dim">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
