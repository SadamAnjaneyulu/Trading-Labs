import Link from "next/link";
import { auth, signOut } from "@/auth";
import { SettingsClient } from "@/components/SettingsClient";
import { PageHeader } from "@/components/ui";
import { ApiKeysPanel } from "@/components/ApiKeysPanel";
import { isAdminEmail } from "@/lib/admin";
import { ConventionsPanel } from "@/components/ConventionsPanel";
import { conventionsFile } from "@/lib/research/conventions";
import { ModelPanel } from "@/components/ModelPanel";
import { agentEnv } from "@/lib/agentEnv";
import { configured, needsNoModel } from "@/lib/ai";
import { usedToday } from "@/lib/meter";
import { db } from "@/lib/db";
import { CASES, summarise } from "@/lib/modelCases";
import { LessonList } from "@/components/LessonList";

export const metadata = { title: "Settings and backup" };

export default async function Settings() {
  const session = await auth();
  const calls = isAdminEmail(session?.user?.email)
    ? await db.agentCall.findMany({ where: { at: { gt: new Date(Date.now() - 7 * 86_400_000) } }, orderBy: { at: "desc" }, take: 2_000 }).catch(() => [])
    : [];
  const lessons = isAdminEmail(session?.user?.email)
    ? await db.lesson.findMany({ where: { userId: session!.user!.id }, orderBy: { id: "desc" }, select: { id: true, asked: true, text: true, active: true } }).catch(() => [])
    : [];
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  return (
    <>
      <PageHeader title="Settings and backup">
        Your lab is stored under your account and only you can read it.
      </PageHeader>
      <SettingsClient signOutAction={doSignOut} user={{ name: session?.user?.name ?? "", email: session?.user?.email ?? "" }} />
      {isAdminEmail(session?.user?.email) && (
        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <ModelPanel providers={configured(agentEnv())} stats={summarise(calls)} cases={CASES.flatMap((c, index) => (needsNoModel(c.history) ? [] : [{ name: c.name, index }]))} all={CASES.length}
            used={Object.fromEntries(configured(agentEnv()).map((p) => [p, usedToday(calls.filter((c) => c.provider === p), p, new Date())]))} />
          <LessonList lessons={lessons} />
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
