import { auth } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError } from "@/lib/engine";
import { MarketDataClient } from "@/components/MarketDataClient";
import { PageHeader } from "@/components/ui";
import { directUploads } from "@/lib/storage";

export const metadata = { title: "Data" };

export default async function MarketData() {
  const session = await auth();
  const userId = session?.user?.id ?? "";
  const email = session?.user?.email?.toLowerCase() ?? "";
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  // Not awaited: the page shows at once and the list fills in when the engine answers.
  const holdings = engine.lakeHoldings().then(
    (data) => ({ data, error: null }),
    (e) => ({ data: null, error: e instanceof EngineError ? e.message : "Could not read the market data lake." }),
  );
  const instruments = await db.instrument.findMany({ where: { userId }, orderBy: [{ market: "asc" }, { symbol: "asc" }] });
  return (
    <>
      <PageHeader section="Data" title="Data">
        The bar history that backtests and the research agent run on. Bars are stored as compressed Parquet files and read with DuckDB,
        so years of minute data stay fast to query.
      </PageHeader>
      <MarketDataClient holdings={holdings} instruments={instruments} isAdmin={!!email && admins.includes(email)} directUpload={directUploads()} />
    </>
  );
}
