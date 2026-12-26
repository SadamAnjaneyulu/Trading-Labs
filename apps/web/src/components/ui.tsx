import type { GateVerdict } from "@/lib/gates";

/** Page title block. `section` is the nav group the page lives in, shown as a quiet breadcrumb. */
export function PageHeader({ title, children, actions }: { title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="max-w-3xl">
        <h1 className="text-page font-semibold tracking-[-0.01em]">{title}</h1>
        {children && <div className="mt-2 max-w-[72ch] text-lead text-dim">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Kpi({ label, value, note, accent }: { label: string; value: React.ReactNode; note?: React.ReactNode; accent?: boolean }) {
  return (
    <div className="min-w-0 border-t border-line pt-3">
      <div className="text-label text-dim">{label}</div>
      <div className={`figure mt-1.5 break-words text-figure font-medium ${accent ? "text-accent" : "text-text"}`}>{value}</div>
      {note && <div className="hint mt-1">{note}</div>}
    </div>
  );
}

const verdictTone: Record<GateVerdict["kind"], string> = {
  none: "border-line text-mute",
  partial: "border-caution/35 text-caution",
  fail: "border-loss/35 text-loss",
  pass: "border-gain/35 text-gain",
};
const verdictDot: Record<GateVerdict["kind"], string> = { none: "bg-mute", partial: "bg-caution", fail: "bg-loss", pass: "bg-gain" };

export function GateBadge({ v }: { v: GateVerdict }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-label font-medium ${verdictTone[v.kind]}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${verdictDot[v.kind]}`} />
      {v.text}
    </span>
  );
}

export function Empty({ title, children, action }: { title?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 py-2">
      {title && <p className="text-title font-semibold text-text">{title}</p>}
      <div className="max-w-[60ch] leading-relaxed text-dim">{children}</div>
      {action}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-[var(--r-ctl)] border border-loss/35 bg-loss-soft px-4 py-2.5 text-body leading-relaxed text-loss">
      {children}
    </p>
  );
}

/** A short confirmation shown next to the button that caused it. Screen readers hear it once. */
export function Saved({ children }: { children: React.ReactNode }) {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-label text-gain">
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4.5 10.5l3.3 3.3 7.7-7.8" />
      </svg>
      {children}
    </span>
  );
}

/** Small section heading inside a page, with an optional line of context under it. */
export function SectionHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-3">
      <h2 className="text-heading font-semibold">{title}</h2>
      {children && <p className="hint mt-0.5">{children}</p>}
    </div>
  );
}

/** Explanations of how to read a plot are kept out of the screens; they belong in the docs. Kept as a no op so callers stay simple. */
export function Note(_: { children: React.ReactNode }) {
  return null;
}

/** One live reading: what is happening now, in a sentence, with when it was read. */
export function LiveLine({ children, at }: { children: React.ReactNode; at?: string }) {
  return (
    <p className="flex items-baseline gap-2.5 rounded-[var(--r-pane)] border border-line bg-panel px-3.5 py-2 text-body leading-snug">
      <span aria-hidden className="size-[7px] flex-none self-center rounded-full bg-gain shadow-[0_0_0_3px_var(--color-gain-soft)]" />
      <span className="flex-1 font-medium">{children}</span>
      {at && <span className="num flex-none text-caption text-mute">{at}</span>}
    </p>
  );
}

/** The one sentence a result page opens with. */
export function Verdict({ bad, children }: { bad: boolean; children: React.ReactNode }) {
  return (
    <p className={`flex items-baseline gap-2.5 rounded-[var(--r-pane)] border px-3.5 py-2.5 text-lead font-medium leading-snug ${bad ? "border-loss/35 bg-loss-soft text-loss" : "border-line bg-panel"}`}>
      <span aria-hidden className={`size-[7px] flex-none self-center rounded-full ${bad ? "bg-loss" : "bg-gain shadow-[0_0_0_3px_var(--color-gain-soft)]"}`} />
      <span className="flex-1">{children}</span>
    </p>
  );
}

/** Figures in a ruled grid, five to a row on a wide screen. */
export function Metrics({ items }: { items: { label: string; value: React.ReactNode; note?: React.ReactNode }[] }) {
  return (
    <dl className="@container overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel">
      <div className="-mb-px -mr-px grid grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-5">
        {items.map((m) => (
          <div key={m.label} className="border-b border-r border-line px-4 py-3">
            <dt className="text-label text-dim">{m.label}</dt>
            <dd className="num mt-1 text-figure font-medium">{m.value}</dd>
            {m.note && <dd className="mt-1 text-caption text-mute">{m.note}</dd>}
          </div>
        ))}
      </div>
    </dl>
  );
}

/** A titled pane: the heading on the left, a short reading on the right. */
export function Pane({ title, aside, children, className = "", flush }: { title: string; aside?: React.ReactNode; children: React.ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={`min-w-0 rounded-[var(--r-pane)] border border-line bg-panel ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3">
        <h2 className="text-title font-semibold">{title}</h2>
        {aside && <span className="num text-label text-mute">{aside}</span>}
      </div>
      <div className={flush ? "" : "p-4"}>{children}</div>
    </section>
  );
}
