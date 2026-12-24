import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { PortfolioDesk } from "@/components/PortfolioDesk";
import { PageHeader } from "@/components/ui";
import { renewFor } from "@/lib/brokers/session";
import { statuses } from "@/lib/brokers/store";
import { BROKER_IDS } from "@/lib/brokers/types";

export const metadata = { title: "Portfolio" };

export default async function PortfolioPage() {
  const userId = (await auth())?.user?.id;
  if (!userId) redirect("/login");

  await renewFor(userId);
  const initial = await statuses(userId, BROKER_IDS).catch(() => null);

  return (
    <>
      <PageHeader title="Portfolio" actions={<Link className="btn btn-sm" href="/app/brokers">Manage brokers</Link>}>
        Balance, P&amp;L and today&apos;s orders from your connected brokers. This page only reads.
      </PageHeader>
      <PortfolioDesk initial={initial} />
    </>
  );
}
