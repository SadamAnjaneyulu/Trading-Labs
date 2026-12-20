import { redirect } from "next/navigation";
import { auth, providerList, signIn } from "@/auth";

export const metadata = { title: "Sign in" };

export default async function Login() {
  if ((await auth())?.user) redirect("/app");
  return (
    <main className="flex min-h-screen items-center justify-center px-6">
      <div className="w-full max-w-sm">
        <p className="text-xl font-bold text-flame">Trading Labs</p>
        <h1 className="mt-6 text-2xl font-semibold">Sign in to your lab</h1>
        <p className="mt-2 text-dim">Your strategies and results are private to your account.</p>
        <div className="mt-8 flex flex-col gap-3">
          {providerList.length === 0 && (
            <p className="hint">
              No sign in provider is set up. Add AUTH_GITHUB_ID and AUTH_GITHUB_SECRET (or the Google pair) to the
              environment.
            </p>
          )}
          {providerList.map((p) => (
            <form
              key={p.id}
              action={async () => {
                "use server";
                await signIn(p.id, { redirectTo: "/app" });
              }}
            >
              <button type="submit" className="btn w-full py-3">
                Continue with {p.name}
              </button>
            </form>
          ))}
        </div>
      </div>
    </main>
  );
}
