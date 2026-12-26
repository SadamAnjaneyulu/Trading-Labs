import { getSearchRun, listCheckedRuns, listStrategies, listTradeSources } from "@/lib/data";
import { ValidateClient } from "@/components/ValidateClient";
import { RobustnessView } from "@/components/RobustnessView";
import type { ChecksView } from "@/components/ChecksCard";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Robustness" };

export default async function Validate({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const [{ run: picked }, sources, all, checked] = await Promise.all([searchParams, listTradeSources(), listStrategies(), listCheckedRuns()]);
  const id = picked && checked.some((c) => c.id === picked) ? picked : checked[0]?.id;
  const run = id ? await getSearchRun(id) : null;
  const r = run && (run.summary as { kind?: string } | null)?.kind === "checks" ? (run.summary as ChecksView) : null;
  return (
    <>
      <PageHeader title="Robustness"
        actions={checked.length > 0 && (
          <form className="flex items-end gap-2">
            <label className="field">
              <span className="sr-only">Checked run</span>
              <select name="run" defaultValue={id} className="input max-w-[28rem]">
                {checked.map((c) => <option key={c.id} value={c.id}>{`${c.at}  ${c.title}`}</option>)}
              </select>
            </label>
            <button type="submit" className="btn">Show</button>
          </form>
        )} />
      {r && run ? <RobustnessView r={r} runId={run.id} /> : <p className="text-body text-mute">No run has been through the six checks yet.</p>}
      <h2 className="mb-3 mt-10 text-heading font-semibold">Test your own numbers</h2>
      <ValidateClient strategies={sources} all={all.map((s) => ({ id: s.id, name: s.name }))} />
    </>
  );
}
