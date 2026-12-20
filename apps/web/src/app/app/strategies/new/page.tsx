import { StrategyForm } from "@/components/StrategyForm";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New strategy" };

export default function NewStrategy() {
  return (
    <>
      <PageHeader section="Research / Strategies" title="New strategy">
        Write the hypothesis and the result that would prove it wrong before you look at any backtest. Everything else can be
        filled in later.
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
