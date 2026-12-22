import { listStrategies, listTradeSources } from "@/lib/data";
import { ValidateClient } from "@/components/ValidateClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Robustness" };

export default async function Validate() {
  const [sources, all] = await Promise.all([listTradeSources(), listStrategies()]);
  return (
    <>
      <PageHeader section="Validate" title="Robustness">
        Tests that account for the search itself. Run them on frozen rules and the full set of combinations you tried. PBO and the noise
        percentile can be saved to a strategy so its gates can be checked.
      </PageHeader>
      <ValidateClient strategies={sources} all={all.map((s) => ({ id: s.id, name: s.name }))} />
    </>
  );
}
