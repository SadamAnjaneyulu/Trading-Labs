import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { STAGES } from "@/lib/constants";
import { evaluateGates } from "@/lib/gates";
import { num, pct, pf } from "@/lib/format";
import { GateBadge, PageHeader } from "@/components/ui";

export const metadata = { title: "Pipeline" };

export default async function Pipeline() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  return (
    <>
      <PageHeader section="Research" title="Pipeline">
        Hypothesis, mechanism, signal, exact rules, test, falsification. Mass search creates candidates; frozen
        validation and an untouched out of sample period decide what survives.
      </PageHeader>
      <Link href="/app/strategies/new" className="btn-primary mb-5">
        New idea
      </Link>
      <div className="grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-3">
        {STAGES.map((st) => {
          const items = rows.filter((r) => r.stage === st.id);
          return (
            <section key={st.id} aria-label={st.name} className="min-h-48 rounded-xl border border-line bg-panel p-3">
              <h2 className="flex justify-between text-[14px] font-semibold">
                {st.name} <span className="num text-flame">{items.length}</span>
              </h2>
              <p className="hint mb-3">{st.desc}</p>
              <ul className="space-y-2">
                {items.map((s) => (
                  <li key={s.id}>
                    <Link href={`/app/strategies/${s.id}`} className="block rounded-lg border border-line bg-raise p-3 hover:border-flame">
                      <span className="block text-[14px] font-medium">{s.name}</span>
                      <span className="mt-1 block">
                        <span className="chip">{s.market}</span> {s.instrument && <span className="chip">{s.instrument}</span>}
                      </span>
                      <span className="num mt-2 block text-[12px] text-mute">
                        Sharpe {num(s.backtest.sharpe)}, PF {pf(s.backtest.pf, s.backtest.pfInfinite)}, DD {pct(s.backtest.dd)}
                      </span>
                      <span className="mt-1 block">
                        <GateBadge v={evaluateGates(s.validation, gates)} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
