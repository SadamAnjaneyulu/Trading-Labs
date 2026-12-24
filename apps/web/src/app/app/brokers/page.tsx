import { cookies, headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { BrokerDesk } from "@/components/BrokerDesk";
import { FuturesPlatforms } from "@/components/FuturesPlatforms";
import { PageHeader } from "@/components/ui";
import { ERROR_COOKIE, redirectUri } from "@/lib/brokers/flow";
import { renewFor } from "@/lib/brokers/session";
import { statuses } from "@/lib/brokers/store";
import { BROKER_IDS, isBroker, type BrokerId } from "@/lib/brokers/types";

export const metadata = { title: "Brokers" };

type Search = { connected?: string; failed?: string };

export default async function BrokersPage({ searchParams }: { searchParams: Promise<Search> }) {
  const userId = (await auth())?.user?.id;
  if (!userId) redirect("/login");

  const { connected, failed } = await searchParams;
  const request = await headers();
  const redirects = Object.fromEntries(BROKER_IDS.map((id) => [id, redirectUri(request, id)])) as Record<BrokerId, string>;
  const reason = isBroker(failed) ? (await cookies()).get(ERROR_COOKIE)?.value ?? "The login did not finish. Try again." : null;
  await renewFor(userId);
  const initial = await statuses(userId, BROKER_IDS).catch(() => null);

  return (
    <>
      <PageHeader title="Brokers" actions={<Link className="btn btn-sm" href="/app/portfolio">Open Portfolio</Link>}>
        Connect and manage your brokers here. Indian broker connections are read-only; futures platforms are below. Balance, P&amp;L and orders are under Portfolio. ICICI Direct also supplies the Indian prices under Markets.
      </PageHeader>
      <BrokerDesk initial={initial} redirects={redirects} justConnected={isBroker(connected) ? connected : null} loginError={reason} />
      <FuturesPlatforms />
    </>
  );
}
