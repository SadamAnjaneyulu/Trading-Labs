import type { GateVerdict } from "@/lib/gates";

/** Page title block. `section` is the nav group the page lives in, shown as a quiet breadcrumb. */
export function PageHeader({ title, children, actions }: { title: string; children?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b border-line pb-5">
      <div className="max-w-3xl">
        <h1 className="text-[26px] font-bold leading-tight tracking-[-0.02em] md:text-[28px]">{title}</h1>
        {children && <div className="mt-1.5 max-w-[72ch] text-[15.5px] leading-relaxed text-dim">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Kpi({ label, value, note, accent }: { label: string; value: React.ReactNode; note?: React.ReactNode; accent?: boolean }) {
  return (
    <div className="min-w-0 rounded-[9px] border border-line bg-panel px-4 py-3.5 transition-colors hover:border-line-strong" style={{ boxShadow: "var(--shadow-panel)" }}>
      <div className="text-[13.5px] font-medium text-dim">{label}</div>
      <div className={`figure mt-1 break-words text-[22px] font-bold leading-tight tracking-[-0.015em] ${accent ? "text-accent" : "text-text"}`}>{value}</div>
      {note && <div className="hint mt-1 text-[13px]">{note}</div>}
    </div>
  );
}

const verdictTone: Record<GateVerdict["kind"], string> = {
  none: "border-line bg-raise text-mute",
  partial: "border-caution/35 bg-caution-soft text-caution",
  fail: "border-loss/35 bg-loss-soft text-loss",
  pass: "border-gain/35 bg-gain-soft text-gain",
};
const verdictDot: Record<GateVerdict["kind"], string> = { none: "bg-mute", partial: "bg-caution", fail: "bg-loss", pass: "bg-gain" };

export function GateBadge({ v }: { v: GateVerdict }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[13px] font-semibold ${verdictTone[v.kind]}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${verdictDot[v.kind]}`} />
      {v.text}
    </span>
  );
}

export function Empty({ title, children, action }: { title?: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-[9px] border border-dashed border-line-strong bg-desk/50 px-5 py-6">
      {title && <p className="text-[17px] font-semibold tracking-[-0.01em] text-text">{title}</p>}
      <div className="max-w-[60ch] text-[15px] leading-relaxed text-dim">{children}</div>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="flex items-start gap-2.5 rounded-[8px] border border-loss/35 border-l-[3px] border-l-loss bg-loss-soft px-4 py-2.5 text-[14.5px] leading-relaxed text-loss">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-1 flex-none">
        <path d="M10 3.2 2.8 16h14.4L10 3.2ZM10 8v3.6M10 13.8h.01" />
      </svg>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** A short confirmation shown next to the button that caused it. Screen readers hear it once. */
export function Saved({ children }: { children: React.ReactNode }) {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 rounded-full border border-gain/30 bg-gain-soft px-2.5 py-0.5 text-[13.5px] font-medium text-gain">
      <svg width="13" height="13" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
      <h2 className="text-[18.5px] font-semibold tracking-[-0.01em]">{title}</h2>
      {children && <p className="hint mt-0.5">{children}</p>}
    </div>
  );
}

/** What a plot shows and what it cannot tell you, in plain words, right under the plot. */
export function Note({ children }: { children: React.ReactNode }) {
  return <p className="note max-w-none text-pretty">{children}</p>;
}

/** The one sentence a result page opens with. */
export function Verdict({ bad, children }: { bad: boolean; children: React.ReactNode }) {
  return (
    <p
      className={`flex items-start gap-3 rounded-[10px] border border-l-[4px] px-4 py-3.5 text-[17.5px] font-semibold leading-snug ${
        bad
          ? "border-loss/35 border-l-loss bg-loss-soft text-loss"
          : "border-gain/30 border-l-gain bg-gain-soft/60 text-text"
      }`}
    >
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`mt-0.5 flex-none ${bad ? "text-loss" : "text-gain"}`}>
        {bad ? <path d="M10 3.2 2.8 16h14.4L10 3.2ZM10 8v3.6M10 13.8h.01" /> : <path d="M4.5 10.5l3.3 3.3 7.7-7.8" />}
      </svg>
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Figures in a ruled grid, five to a row on a wide screen. */
export function Metrics({ items }: { items: { label: string; value: React.ReactNode; note?: React.ReactNode }[] }) {
  return (
    <dl className="@container overflow-hidden rounded-[10px] border border-line bg-panel" style={{ boxShadow: "var(--shadow-panel)" }}>
      <div className="-mb-px -mr-px grid grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-5">
        {items.map((m) => (
          <div key={m.label} className="border-b border-r border-line px-4 py-3.5 transition-colors hover:bg-raise/45">
            <dt className="text-[13.5px] font-medium text-dim">{m.label}</dt>
            <dd className="num mt-1 text-[21px] font-bold leading-tight tracking-[-0.015em]">{m.value}</dd>
            {m.note && <dd className="mt-1 text-[13px] leading-snug text-mute">{m.note}</dd>}
          </div>
        ))}
      </div>
    </dl>
  );
}
