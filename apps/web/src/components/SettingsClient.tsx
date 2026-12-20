"use client";

import { useState, useTransition } from "react";
import { exportData } from "@/app/actions";
import { useOutput } from "./Output";
import { ErrorNote, Saved } from "./ui";

export function SettingsClient({ signOutAction, user }: { signOutAction: () => Promise<void>; user: { name: string; email: string } }) {
  const { log } = useOutput();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="panel">
        <h2 className="panel-title">Account</h2>
        <dl className="grid grid-cols-[6rem_1fr] gap-y-2 text-[14px]">
          <dt className="text-mute">Name</dt>
          <dd>{user.name || "Not shared by your sign in provider"}</dd>
          <dt className="text-mute">Email</dt>
          <dd className="break-all">{user.email || "Not shared by your sign in provider"}</dd>
        </dl>
        <form action={signOutAction} className="mt-5">
          <button className="btn" type="submit">
            Sign out
          </button>
        </form>
      </section>
      <section className="panel">
        <h2 className="panel-title">Backup</h2>
        <p className="mb-4 leading-relaxed text-dim">
          Download every strategy, ledger entry, gate setting and prop firm rule set as one JSON file. Keep it somewhere you trust.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn-primary"
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setErr(null);
                setDone(null);
                const r = await exportData();
                if (!r.ok) return setErr(r.error);
                const name = `trading-labs-${new Date().toISOString().slice(0, 10)}.json`;
                const url = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" }));
                const a = document.createElement("a");
                a.href = url;
                a.download = name;
                a.click();
                URL.revokeObjectURL(url);
                setDone(`Downloaded ${name}`);
                log(`Backup downloaded: ${r.data.strategies.length} ${r.data.strategies.length === 1 ? "strategy" : "strategies"} in ${name}`);
              })
            }
          >
            {pending ? "Preparing" : "Download backup"}
          </button>
          {done && <Saved>{done}</Saved>}
        </div>
        {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
      </section>
    </div>
  );
}
