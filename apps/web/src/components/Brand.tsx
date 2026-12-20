import Link from "next/link";

/**
 * The Trading Labs mark: three bars that narrow from top to bottom, the way a research pipeline
 * narrows many ideas down to the few that earn capital.
 */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="5.25" stroke="var(--color-accent)" strokeWidth="1.5" />
      <rect x="5" y="6" width="14" height="2.4" rx="1.2" fill="var(--color-accent)" />
      <rect x="7.5" y="10.8" width="9" height="2.4" rx="1.2" fill="var(--color-accent)" opacity="0.8" />
      <rect x="10" y="15.6" width="4" height="2.4" rx="1.2" fill="var(--color-accent)" opacity="0.6" />
    </svg>
  );
}

export function Wordmark({ href = "/", className = "" }: { href?: string; className?: string }) {
  return (
    <Link href={href} className={`inline-flex items-center gap-2.5 text-[16px] font-semibold tracking-[-0.01em] text-text ${className}`}>
      <Mark />
      <span>Trading Labs</span>
    </Link>
  );
}
