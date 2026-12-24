"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { runAllChecks } from "@/app/runActions";
import { STEP_NAMES } from "@/lib/checks";
import type { CheckStep } from "@/lib/engine";
import { ErrorNote } from "./ui";

/** The user's choice to run past where the tests stopped. The final exam is never one of them (ExamPanel). */
export function CarryOn({ runId, combination, isEnd, next, goPast }: {
  runId: string; combination: number; isEnd: string; next: CheckStep["key"]; goPast: CheckStep["key"][];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = () => {
    start(async () => {
      setError(null);
      const r = await runAllChecks({ runId, combination, isEnd, goPast });
      if (!r.ok) return setError(r.error);
      router.push(`/app/runs/${r.data.runId}`);
    });
  };
  return (
    <div className="mt-2">
      <button type="button" className="btn btn-sm" disabled={pending} onClick={run}>
        {pending ? "Testing" : `Go on to ${STEP_NAMES[next]} anyway`}
      </button>
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  );
}
