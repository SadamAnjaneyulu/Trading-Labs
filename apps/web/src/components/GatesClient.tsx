"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveGates } from "@/app/actions";
import { GATES, type GateThresholds } from "@/lib/constants";
import { useOutput } from "./Output";
import { ErrorNote } from "./ui";

export function GatesClient({ init }: { init: GateThresholds }) {
  const router = useRouter();
  const { log } = useOutput();
  const [vals, setVals] = useState<Record<string, string>>(Object.fromEntries(GATES.map((g) => [g.key, init[g.key] == null ? "" : String(init[g.key])])));
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="panel"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErr(null);
          const body = Object.fromEntries(GATES.map((g) => [g.key, vals[g.key].trim() === "" ? null : Number(vals[g.key])]));
          if (Object.values(body).some((v) => v !== null && !Number.isFinite(v))) return setErr("Every threshold must be a number or empty.");
          const r = await saveGates(body);
          if (!r.ok) return setErr(r.error);
          setMsg("Thresholds saved");
          log("Gate thresholds saved");
          router.refresh();
        });
      }}
    >
      <h2 className="panel-title">Your thresholds</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {GATES.map((g) => (
          <label key={g.key} className="field">
            {g.label}
            <input className="input num" inputMode="decimal" value={vals[g.key]} onChange={(e) => setVals({ ...vals, [g.key]: e.target.value })} />
          </label>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" type="submit" disabled={pending}>
          Save thresholds
        </button>
        {msg && <span className="text-[13px] text-gain">{msg}</span>}
      </div>
      {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
    </form>
  );
}
