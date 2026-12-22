import Link from "next/link";

/** The Trading Labs mark: a rising price line on a solid square. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" fill="none" aria-hidden="true">
      <rect width="26" height="26" rx="5" fill="var(--color-accent)" />
      <path d="M5.5 17l4.6-5 4 3.2 6.4-7.4" stroke="var(--color-on-accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Wordmark({ href = "/", className = "" }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 text-[18px] font-bold text-text ${className}`}>
      <Mark />
      <span>Trading Labs</span>
    </Link>
  );
}
