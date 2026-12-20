import { StrategyForm } from "@/components/StrategyForm";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New strategy" };

export default function NewStrategy() {
  return (
    <>
      <PageHeader section="Research" title="New idea">
        Write the hypothesis and the result that would kill it before you look at any backtest.
      </PageHeader>
      <StrategyForm
        init={{
          name: "",
          market: "US futures prop",
          stage: "idea",
          instrument: "",
          timeframe: "",
          account: "",
          hypothesis: "",
          mechanism: "",
          rules: "",
          falsify: "",
          notes: "",
          backtest: {},
          forward: {},
          validation: {},
        }}
      />
    </>
  );
}
