"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { saveGates } from "@/app/actions";
import { GATES, type GateThresholds } from "@/lib/constants";
import { useOutput } from "./Output";
import { ErrorNote, Saved } from "./ui";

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
          const bad = GATES.filter((g) => body[g.key] !== null && !Number.isFinite(body[g.key]));
          if (bad.length) return setErr(`${bad.map((g) => g.label).join(", ")}: enter a number, or leave it empty to switch that gate off.`);
          const r = await saveGates(body);
          if (!r.ok) return setErr(r.error);
          setMsg("Gates saved");
          log(`Gates saved: ${GATES.map((g) => `${g.label} ${body[g.key] ?? "off"}`).join(", ")}`);
          router.refresh();
        });
      }}
    >
      <h2 className="panel-title">Your pass marks</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {GATES.map((g) => (
          <label key={g.key} className="field">
            {g.label}
            <input
              className="input num"
              inputMode="decimal"
              placeholder="Off"
              value={vals[g.key]}
              aria-invalid={vals[g.key].trim() !== "" && !Number.isFinite(Number(vals[g.key]))}
              onChange={(e) => {
                setMsg(null);
                setErr(null);
                setVals({ ...vals, [g.key]: e.target.value });
              }}
            />
          </label>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" type="submit" disabled={pending}>
          {pending ? "Saving" : "Save gates"}
        </button>
        {msg && <Saved>{msg}</Saved>}
      </div>
      {err && <div className="mt-3"><ErrorNote>{err}</ErrorNote></div>}
    </form>
  );
}
