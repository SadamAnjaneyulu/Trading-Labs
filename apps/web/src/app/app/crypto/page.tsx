import { CryptoChart } from "@/components/CryptoChart";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Crypto" };

export default function Crypto() {
  return (
    <>
      <PageHeader section="Data" title="Crypto">
        Live Binance prices, day and night. The same pairs are open to backtests and the research agent, read when needed and never stored.
      </PageHeader>
      <CryptoChart />
    </>
  );
}
