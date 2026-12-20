import type { GateVerdict } from "@/lib/gates";

export function PageHeader({ section, title, children }: { section: string; title: string; children?: React.ReactNode }) {
  return (
    <header className="mb-7 max-w-3xl">
      <p className="text-[13px] font-semibold text-flame">{section}</p>
      <h1 className="mt-1 text-3xl font-semibold tracking-tight">{title}</h1>
      {children && <div className="mt-2 leading-relaxed text-dim">{children}</div>}
    </header>
  );
}

export function Kpi({ label, value, note, accent }: { label: string; value: React.ReactNode; note?: React.ReactNode; accent?: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-panel p-4">
      <div className="text-[13px] text-mute">{label}</div>
      <div className={`figure mt-1 text-2xl font-semibold ${accent ? "text-flame" : ""}`}>{value}</div>
      {note && <div className="hint mt-1">{note}</div>}
    </div>
  );
}

const verdictColor: Record<GateVerdict["kind"], string> = {
  none: "text-mute",
  partial: "text-caution",
  fail: "text-loss",
  pass: "text-gain",
};

export function GateBadge({ v }: { v: GateVerdict }) {
  return <span className={`text-[13px] ${verdictColor[v.kind]}`}>{v.text}</span>;
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-2 text-dim">{children}</p>;
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-lg border border-loss/40 bg-loss/10 px-3 py-2 text-[13px] text-loss">
      {children}
    </p>
  );
}
