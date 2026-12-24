import { Suspense } from "react";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError } from "@/lib/engine";
import { MarketDataClient } from "@/components/MarketDataClient";
import { PageHeader } from "@/components/ui";
import { directUploads } from "@/lib/storage";
import { isAdminEmail } from "@/lib/admin";
import { NseCoverage } from "@/components/NseCoverage";

export const metadata = { title: "Data" };

async function Nse() {
  const result = await engine.lakeNse().then(
    (data) => ({ data, error: null }),
    (e) => ({ data: null, error: e instanceof EngineError ? e.message : "Could not read the NSE files." }),
  );
  return <NseCoverage {...result} />;
}

export default async function MarketData() {
  const session = await auth();
  const userId = session?.user?.id ?? "";
  const isAdmin = isAdminEmail(session?.user?.email);
  // Not awaited: the page shows at once and the list fills in when the engine answers.
  const holdings = engine.lakeHoldings().then(
    (data) => ({ data, error: null }),
    (e) => ({ data: null, error: e instanceof EngineError ? e.message : "Could not read the market data lake." }),
  );
  const instruments = await db.instrument.findMany({ where: { userId }, orderBy: [{ market: "asc" }, { symbol: "asc" }] });
  return (
    <>
      <PageHeader title="Data">
        The bar history that backtests and the research agent run on. Bars are stored as compressed Parquet files and read with DuckDB,
        so years of minute data stay fast to query.
      </PageHeader>
      <MarketDataClient holdings={holdings} instruments={instruments} isAdmin={isAdmin} directUpload={directUploads()} />
      {isAdmin && (
        <section className="panel mt-5">
          <h2 className="panel-title">NSE end of day files</h2>
          <Suspense fallback={<p className="text-[15px] text-dim" role="status">Reading what is stored…</p>}>
            <Nse />
          </Suspense>
        </section>
      )}
    </>
  );
}
