import Link from "next/link";

/** The Trading Labs mark: a rising price line on a solid square. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" fill="none" aria-hidden="true" className="flex-none">
      <rect width="26" height="26" rx="6" fill="var(--color-accent)" />
      <path d="M5 18.5h16" stroke="var(--color-on-accent)" strokeOpacity="0.28" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M5.5 16.5l4.4-4.8 3.9 3 6.7-7.2" stroke="var(--color-on-accent)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="20.5" cy="7.5" r="1.5" fill="var(--color-on-accent)" />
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
