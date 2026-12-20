import type { GateVerdict } from "@/lib/gates";

/** Page title block. `section` is the nav group the page lives in, shown as a quiet breadcrumb. */
export function PageHeader({ section, title, children, actions }: { section: string; title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b border-line pb-6">
      <div className="max-w-3xl">
        <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-mute">{section}</p>
        <h1 className="mt-1 text-[28px] font-semibold leading-tight tracking-[-0.02em] md:text-[32px]">{title}</h1>
        {children && <div className="mt-2.5 max-w-[68ch] text-[15px] leading-relaxed text-dim">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Kpi({ label, value, note, accent }: { label: string; value: React.ReactNode; note?: React.ReactNode; accent?: boolean }) {
  return (
    <div className="rounded-[10px] border border-line bg-panel px-4 py-3.5">
      <div className="text-[12.5px] text-mute">{label}</div>
      <div className={`figure mt-1.5 text-[22px] font-medium leading-none ${accent ? "text-accent" : "text-text"}`}>{value}</div>
      {note && <div className="hint mt-1.5">{note}</div>}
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
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[12px] font-medium ${verdictTone[v.kind]}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${verdictDot[v.kind]}`} />
      {v.text}
    </span>
  );
}

export function Empty({ title, children, action }: { title?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 py-2">
      {title && <p className="text-[15px] font-semibold text-text">{title}</p>}
      <div className="max-w-[60ch] leading-relaxed text-dim">{children}</div>
      {action}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-[6px] border border-loss/35 bg-loss/10 px-3 py-2 text-[13px] leading-relaxed text-loss">
      {children}
    </p>
  );
}

/** A short confirmation shown next to the button that caused it. Screen readers hear it once. */
export function Saved({ children }: { children: React.ReactNode }) {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-[13px] text-gain">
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
      <h2 className="text-[15px] font-semibold">{title}</h2>
      {children && <p className="hint mt-0.5">{children}</p>}
    </div>
  );
}
