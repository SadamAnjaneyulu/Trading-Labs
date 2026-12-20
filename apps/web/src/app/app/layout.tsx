import { redirect } from "next/navigation";
import { auth, signOut } from "@/auth";
import { Sidebar } from "@/components/Sidebar";
import { OutputProvider } from "@/components/Output";

// Engine runs can take a while: allow up to the 300 s limit of a Vercel Hobby function.
export const maxDuration = 300;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  async function doSignOut() {
    "use server";
    await signOut({ redirectTo: "/" });
  }
  return (
    <div className="min-h-screen md:flex">
      <Sidebar user={{ name: session.user.name ?? "", email: session.user.email ?? "" }} signOutAction={doSignOut} />
      <OutputProvider>
        <main id="main" className="min-w-0 flex-1 px-4 pb-28 pt-6 sm:px-6 md:px-10 md:pt-10">
          <div className="mx-auto max-w-[1180px]">{children}</div>
        </main>
      </OutputProvider>
    </div>
  );
}
