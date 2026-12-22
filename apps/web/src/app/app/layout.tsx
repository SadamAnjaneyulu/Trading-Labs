import { redirect } from "next/navigation";
import { auth, signOut } from "@/auth";
import { TopBar } from "@/components/TopBar";
import { PageFrame } from "@/components/SectionTabs";
import { OutputProvider } from "@/components/Output";
import { AgentChatProvider } from "@/components/AgentChat";
import { AgentDock } from "@/components/AgentDock";
import { agentReady, isAdminEmail } from "@/lib/admin";

// Engine runs can take a while: allow up to the 300 s limit of a Vercel Hobby function.
export const maxDuration = 300;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  const admin = isAdminEmail(session.user.email);
  const dock = agentReady() && admin;
  return (
    <OutputProvider>
      <AgentChatProvider>
        <TopBar user={{ name: session.user.name ?? "", email: session.user.email ?? "" }} signOutAction={doSignOut} admin={admin} agent={dock} />
        <PageFrame admin={admin}>{children}</PageFrame>
        {dock && <AgentDock />}
      </AgentChatProvider>
    </OutputProvider>
  );
}
