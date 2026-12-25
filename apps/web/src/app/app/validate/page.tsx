import { listStrategies, listTradeSources } from "@/lib/data";
import { ValidateClient } from "@/components/ValidateClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Robustness" };

export default async function Validate() {
  const [sources, all] = await Promise.all([listTradeSources(), listStrategies()]);
  return (
    <>
      <PageHeader title="Robustness" />
      <ValidateClient strategies={sources} all={all.map((s) => ({ id: s.id, name: s.name }))} />
    </>
  );
}
