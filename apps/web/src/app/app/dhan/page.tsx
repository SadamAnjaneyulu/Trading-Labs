import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { dhanStatus } from "@/app/dhanActions";
import { DhanDesk } from "@/components/DhanDesk";
import { PageHeader } from "@/components/ui";
import { isAdminEmail } from "@/lib/admin";

export const metadata = { title: "Dhan recording" };

export default async function DhanPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (!isAdminEmail(session.user.email)) notFound();

  const result = await dhanStatus().catch(() => ({ ok: false as const, error: "Could not load Dhan status. Refresh status to try again." }));
  return (
    <>
      <PageHeader section="Data" title="Dhan recording">
        Connect Dhan to collect market depth and options implied volatility (IV). The server records to Hugging Face storage while your browser is closed.
      </PageHeader>
      <DhanDesk initialStatus={result.ok ? result.data : null} initialError={result.ok ? null : result.error} />
    </>
  );
}
