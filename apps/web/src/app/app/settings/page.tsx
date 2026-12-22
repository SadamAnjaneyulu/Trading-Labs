import Link from "next/link";
import { auth, signOut } from "@/auth";
import { SettingsClient } from "@/components/SettingsClient";
import { PageHeader } from "@/components/ui";
import { ApiKeysPanel } from "@/components/ApiKeysPanel";
import { isAdminEmail } from "@/lib/admin";
import { ConventionsPanel } from "@/components/ConventionsPanel";
import { conventionsFile } from "@/lib/research/conventions";

export const metadata = { title: "Settings and backup" };

export default async function Settings() {
  const session = await auth();
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  return (
    <>
      <PageHeader section="Account" title="Settings and backup">
        Your lab is stored under your account and only you can read it.
      </PageHeader>
      <SettingsClient signOutAction={doSignOut} user={{ name: session?.user?.name ?? "", email: session?.user?.email ?? "" }} />
      {isAdminEmail(session?.user?.email) && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <ApiKeysPanel />
          <ConventionsPanel template={conventionsFile()} />
          <section className="panel">
            <h2 className="panel-title">Groww live</h2>
            <p className="mb-4 leading-relaxed text-dim">Connect your Groww API key to record the order book and options IV in the cloud.</p>
            <Link href="/app/groww" className="btn">Open Groww live</Link>
          </section>
        </div>
      )}
    </>
  );
}
