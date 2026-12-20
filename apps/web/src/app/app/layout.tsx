import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { Sidebar } from "@/components/Sidebar";
import { OutputProvider } from "@/components/Output";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  return (
    <div className="min-h-screen md:flex">
      <Sidebar user={session.user.email ?? session.user.name ?? "Signed in"} />
      <OutputProvider>
        <main className="min-w-0 flex-1 px-5 pb-64 pt-8 md:px-10">
          <div className="mx-auto max-w-6xl">{children}</div>
        </main>
      </OutputProvider>
    </div>
  );
}
