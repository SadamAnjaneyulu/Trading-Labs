import Link from "next/link";
import { Mark } from "@/components/Brand";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6 text-center">
      <Mark size={32} />
      <h1 className="mt-6 text-[24px] font-semibold tracking-[-0.02em]">This page does not exist</h1>
      <p className="mt-2 max-w-[44ch] text-dim">The link may be out of date, or the strategy it pointed to was deleted.</p>
      <div className="mt-8 flex gap-3">
        <Link href="/app" className="btn-primary">
          Go to your lab
        </Link>
        <Link href="/" className="btn">
          Home page
        </Link>
      </div>
    </main>
  );
}
