import { getSearchRun } from "@/lib/data";
import { PageHeader } from "@/components/ui";
import { WindowStudyClient } from "@/components/WindowStudyClient";
import type { StudyRequest, StudyResult } from "@/lib/research/windowStudy";

export const metadata = { title: "Time windows" };

/** ?run= shows a stored study again, so reading it twice does not count as another try. */
export default async function Studies({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const id = (await searchParams).run;
  const run = id ? await getSearchRun(id) : null;
  const summary = run?.summary as ({ kind?: string } & StudyResult) | null | undefined;
  const stored = run && summary?.kind === "window_study"
    ? { id: run.id, tries: run.combinations, request: (run.dataset as { request: StudyRequest }).request, result: summary }
    : null;
  return (
    <>
      <PageHeader title="Time windows">
        Buy or sell over every time window of the day, split by weekday. Fixed code answers it; no AI model is used.
      </PageHeader>
      <WindowStudyClient key={stored?.id ?? "new"} stored={stored} />
    </>
  );
}
