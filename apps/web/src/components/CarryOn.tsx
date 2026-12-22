"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { runAllChecks } from "@/app/runActions";
import { STEP_NAMES } from "@/lib/checks";
import type { CheckStep } from "@/lib/engine";
import { ErrorNote } from "./ui";

/** The user's choice to run past where the tests stopped. Opening the held back days asks twice. */
export function CarryOn({ runId, combination, isEnd, next, goPast }: {
  runId: string; combination: number; isEnd: string; next: CheckStep["key"]; goPast: CheckStep["key"][];
}) {
  const router = useRouter();
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const last = next === "held_back";
  const run = () => {
    if (last && !sure) return setSure(true);
    start(async () => {
      setError(null);
      const r = await runAllChecks({ runId, combination, isEnd, goPast });
      if (!r.ok) return setError(r.error);
      router.push(`/app/runs/${r.data.runId}`);
    });
  };
  return (
    <div className="mt-2">
      {sure && <p className="mb-2 text-[14.5px] text-caution">Once you see these days they cannot test this idea again. Press once more to open them.</p>}
      <button type="button" className="btn btn-sm" disabled={pending} onClick={run}>
        {pending ? "Testing" : last ? (sure ? "Yes, open the held back days" : "Open the held back days anyway") : `Go on to ${STEP_NAMES[next]} anyway`}
      </button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
