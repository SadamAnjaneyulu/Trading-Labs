import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { growwStatus } from "@/app/growwActions";
import { GrowwDesk } from "@/components/GrowwDesk";
import { PageHeader } from "@/components/ui";
import { isAdminEmail } from "@/lib/admin";

export const metadata = { title: "Groww live" };

export default async function GrowwPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (!isAdminEmail(session.user.email)) notFound();

  const result = await growwStatus().catch(() => ({ ok: false as const, error: "Could not load Groww status. Refresh status to try again." }));
  return (
    <>
      <PageHeader section="Data" title="Groww live">
        Connect Groww to collect the order book and options implied volatility (IV). The server records to Hugging Face storage while your browser is closed.
      </PageHeader>
      <GrowwDesk initialStatus={result.ok ? result.data : null} initialError={result.ok ? null : result.error} />
    </>
  );
}
