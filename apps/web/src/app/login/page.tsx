import Link from "next/link";
import { redirect } from "next/navigation";
import { auth, providerList, signIn } from "@/auth";
import { Mark } from "@/components/Brand";

export const metadata = { title: "Sign in" };

const PROVIDER_ICON: Record<string, React.ReactNode> = {
  github: (
    <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  ),
  google: (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.8-5.5 3.8-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.2.8 3.9 1.5l2.7-2.6C16.9 3 14.7 2 12 2 6.5 2 2 6.5 2 12s4.5 10 10 10c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.2-.2-1.7H12z" />
    </svg>
  ),
};

const POINTS = [
  "Strategy registry with hypothesis, rules and falsification test",
  "Deflated Sharpe, overfitting and Reality Check on your own search",
  "Prop firm evaluation simulator with your firm's rules",
];

export default async function Login() {
  if ((await auth())?.user) redirect("/app");
  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <section className="hidden flex-col justify-between border-r border-line bg-desk p-12 lg:flex">
        <Link href="/" className="inline-flex items-center gap-2.5 text-[16px] font-semibold">
          <Mark />
          Trading Labs
        </Link>
        <div className="max-w-[28rem]">
          <p className="text-[28px] font-semibold leading-tight">A research desk that tells you when a backtest could be luck.</p>
          <ul className="mt-8 flex flex-col gap-3.5">
            {POINTS.map((p) => (
              <li key={p} className="flex gap-3 text-[15px] leading-relaxed text-dim">
                <span aria-hidden className="mt-[9px] size-1.5 flex-none rounded-full bg-accent" />
                {p}
              </li>
            ))}
          </ul>
        </div>
        <p className="hint max-w-[40ch]">Research tooling only. Nothing here is investment advice.</p>
      </section>

      <section className="flex flex-col items-center justify-center bg-ink px-6 py-16">
        <div className="panel w-full max-w-[24rem] !p-7" style={{ boxShadow: "var(--shadow-pop)" }}>
          <Link href="/" className="mb-8 inline-flex items-center gap-2.5 text-[16px] font-bold tracking-[-0.015em] lg:hidden">
            <Mark />
            Trading Labs
          </Link>
          <h1 className="text-[25px] font-bold tracking-[-0.02em]">Sign in to your lab</h1>
          <p className="mt-2 text-[14.5px] leading-relaxed text-dim">Your strategies and results are private to your account. A new account is set up the first time you sign in.</p>
          <div className="mt-7 flex flex-col gap-3">
            {providerList.length === 0 && (
              <p role="alert" className="rounded-[8px] border border-caution/35 bg-caution-soft px-3.5 py-2.5 text-[14px] leading-relaxed text-caution">
                Sign in is not set up on this server yet. The owner needs to add AUTH_GITHUB_ID and AUTH_GITHUB_SECRET, or the Google pair, to the environment.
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
                <button type="submit" className="btn h-11 w-full text-[15px]">
                  {PROVIDER_ICON[p.id]}
                  Continue with {p.name}
                </button>
              </form>
            ))}
          </div>
          <p className="hint mt-7 text-center">
            <Link href="/" className="underline decoration-line-strong underline-offset-4 hover:text-text">
              Back to the home page
            </Link>
          </p>
        </div>
      </section>
    </main>
  );
}
