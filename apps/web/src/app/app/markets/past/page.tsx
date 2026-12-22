import Link from "next/link";
import { auth } from "@/auth";
import { MarketTape } from "@/components/MarketTape";
import { RegimeHistory } from "@/components/ResearchCharts";
import { isAdminEmail } from "@/lib/admin";

export const metadata = { title: "Past days" };

const SHOW = [["regime", "Trend or range history"], ["iv", "Recorded volatility"], ["book", "Recorded order book"]] as const;

/** Stored prices and recordings. `live=1` opens the Groww feed that the recordings come from. */
export default async function PastDays({ searchParams }: { searchParams: Promise<{ show?: string; live?: string }> }) {
  const { show, live } = await searchParams;
  const now = SHOW.find(([k]) => k === show)?.[0] ?? "regime";
  const admin = isAdminEmail((await auth())?.user?.email);
  return (
    <div className="space-y-5">
      <nav aria-label="What to look back at" className="flex flex-wrap gap-2">
        {SHOW.map(([k, label]) => <Link key={k} href={`/app/markets/past?show=${k}`} aria-current={k === now ? "page" : undefined} className={k === now ? "btn !border-accent !bg-accent-soft !text-accent" : "btn"}>{label}</Link>)}
      </nav>
      {now === "regime" ? <RegimeHistory /> : <MarketTape key={now + live} admin={admin} history={live !== "1"} kind={now === "iv" ? "iv" : "depth"} />}
    </div>
  );
}
