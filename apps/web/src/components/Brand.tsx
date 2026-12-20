import Link from "next/link";

/** The Trading Labs mark: a plain square with TL in the monospaced face, like a terminal ticker. */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="2.25" stroke="var(--color-text)" strokeWidth="1.5" />
      <text x="12" y="16.2" textAnchor="middle" fontFamily="var(--font-mono)" fontSize="10.5" fontWeight="600" fill="var(--color-text)">TL</text>
    </svg>
  );
}

export function Wordmark({ href = "/", className = "" }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 font-mono text-[14px] font-semibold uppercase tracking-[0.06em] text-text ${className}`}>
      <Mark />
      <span>Trading Labs</span>
    </Link>
  );
}
