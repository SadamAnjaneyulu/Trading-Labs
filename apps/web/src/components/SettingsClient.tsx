"use client";

import { useState, useTransition } from "react";
import { exportData } from "@/app/actions";
import { useOutput } from "./Output";
import { ErrorNote } from "./ui";

export function SettingsClient({ signOutAction }: { signOutAction: () => Promise<void> }) {
  const { log } = useOutput();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="space-y-5">
      <section className="panel">
        <h2 className="panel-title">Backup</h2>
        <p className="mb-4 text-dim">Download every strategy, ledger entry, gate threshold and rule set as one JSON file.</p>
        <button
          className="btn"
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              setErr(null);
              const r = await exportData();
              if (!r.ok) return setErr(r.error);
              const name = `trading-labs-${new Date().toISOString().slice(0, 10)}.json`;
              const url = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" }));
              const a = document.createElement("a");
              a.href = url;
              a.download = name;
              a.click();
              URL.revokeObjectURL(url);
              log(`Exported ${r.data.strategies.length} strategies to ${name}`);
            })
          }
        >
          Export JSON
        </button>
        {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
      </section>
      <section className="panel">
        <h2 className="panel-title">Session</h2>
        <form action={signOutAction}>
          <button className="btn" type="submit">
            Sign out
          </button>
        </form>
      </section>
    </div>
  );
}
