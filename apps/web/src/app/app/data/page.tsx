import { auth } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError, type LakeSeries } from "@/lib/engine";
import { MarketDataClient } from "@/components/MarketDataClient";
import { PageHeader } from "@/components/ui";
import { directUploads } from "@/lib/storage";

export const metadata = { title: "Market data" };

export default async function MarketData() {
  const session = await auth();
  const userId = session?.user?.id ?? "";
  const email = session?.user?.email?.toLowerCase() ?? "";
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  let coverage: LakeSeries[] = [];
  let coverageError: string | null = null;
  try {
    coverage = (await engine.lakeCoverage()).series;
  } catch (e) {
    coverageError = e instanceof EngineError ? e.message : "Could not read the market data lake.";
  }
  const instruments = await db.instrument.findMany({ where: { userId }, orderBy: [{ market: "asc" }, { symbol: "asc" }] });
  return (
    <>
      <PageHeader section="Data" title="Market data">
        The bar history that backtests and the research agent run on. Bars are stored as compressed Parquet files and read with DuckDB,
        so years of minute data stay fast to query.
      </PageHeader>
      <MarketDataClient coverage={coverage} coverageError={coverageError} instruments={instruments} isAdmin={!!email && admins.includes(email)} directUpload={directUploads()} />
    </>
  );
}
