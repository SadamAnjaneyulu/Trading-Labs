import { listTradeSources } from "@/lib/data";
import { ValidateClient } from "@/components/ValidateClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Robustness" };

export default async function Validate() {
  const sources = await listTradeSources();
  return (
    <>
      <PageHeader section="Validate" title="Robustness">
        Tests that account for the search itself. Run them on frozen rules and the full set of combinations you tried, then record the
        results on the strategy so its gates can be checked.
      </PageHeader>
      <ValidateClient strategies={sources} />
    </>
  );
}
