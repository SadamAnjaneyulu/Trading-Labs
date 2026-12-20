import { listTradeSources } from "@/lib/data";
import { ValidateClient } from "@/components/ValidateClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Validation tools" };

export default async function Validate() {
  const sources = await listTradeSources();
  return (
    <>
      <PageHeader section="Backtest" title="Validation tools">
        Tests that account for the search itself. Run them on a frozen strategy and the full set of combinations you tried, then record
        the results on the strategy so its gates can be checked.
      </PageHeader>
      <ValidateClient strategies={sources} />
    </>
  );
}
