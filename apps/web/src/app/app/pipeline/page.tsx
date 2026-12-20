import Link from "next/link";
import { getGates, listStrategies } from "@/lib/data";
import { STAGES } from "@/lib/constants";
import { evaluateGates } from "@/lib/gates";
import { num, pct, pf } from "@/lib/format";
import { GateBadge, PageHeader } from "@/components/ui";
import { Icon } from "@/components/Icon";

export const metadata = { title: "Pipeline" };

export default async function Pipeline() {
  const [rows, gates] = await Promise.all([listStrategies(), getGates()]);
  return (
    <>
      <PageHeader
        section="Research"
        title="Pipeline"
        actions={
          <Link href="/app/strategies/new" className="btn-primary">
            <Icon name="plus" size={16} />
            New strategy
          </Link>
        }
      >
        Every strategy by stage. A wide search creates candidates. Frozen validation and one look at untouched data decide which
        ones move on.
      </PageHeader>
      <div className="grid auto-cols-[minmax(15rem,1fr)] grid-flow-col gap-3 overflow-x-auto pb-3">
        {STAGES.map((st) => {
          const items = rows.filter((r) => r.stage === st.id);
          return (
            <section key={st.id} aria-label={st.name} className="min-h-48 rounded-[10px] border border-line bg-panel p-3">
              <h2 className="flex items-baseline justify-between text-[14px] font-semibold">
                {st.name} <span className={`num text-[13px] ${items.length ? "text-accent" : "text-mute"}`}>{items.length}</span>
              </h2>
              <p className="hint mb-3">{st.desc}</p>
              <ul className="space-y-2">
                {items.map((s) => (
                  <li key={s.id}>
                    <Link href={`/app/strategies/${s.id}`} className="block rounded-[8px] border border-line bg-desk p-3 transition-colors hover:border-line-strong">
                      <span className="block text-[14px] font-medium">{s.name}</span>
                      <span className="mt-1.5 flex flex-wrap gap-1">
                        <span className="chip">{s.market}</span>
                        {s.instrument && <span className="chip">{s.instrument}</span>}
                      </span>
                      <span className="num mt-2 block text-[12px] text-mute">
                        Sharpe {num(s.backtest.sharpe)}, PF {pf(s.backtest.pf, s.backtest.pfInfinite)}, DD {pct(s.backtest.dd)}
                      </span>
                      <span className="mt-2 block">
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
