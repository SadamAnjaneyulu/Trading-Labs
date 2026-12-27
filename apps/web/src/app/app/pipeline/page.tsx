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
        title="Pipeline"
        actions={
          <Link href="/app/strategies/new" className="btn-primary">
            <Icon name="plus" size={16} />
            Test an idea
          </Link>
        }
      >
        Every strategy by stage. A wide search creates candidates. Frozen validation and one look at untouched data decide which
        ones move on.
      </PageHeader>
      <div className="grid auto-cols-[minmax(16rem,1fr)] grid-flow-col gap-3.5 overflow-x-auto pb-4">
        {STAGES.map((st) => {
          const items = rows.filter((r) => r.stage === st.id);
          const topBar = st.id === "live" ? "border-t-gain" : st.id === "paper" ? "border-t-accent" : st.id === "killed" ? "border-t-loss/60" : "border-t-line-strong";
          return (
            <section
              key={st.id}
              aria-label={st.name}
              className={`flex min-h-60 flex-col rounded-[10px] border border-t-[3px] border-line ${topBar} bg-desk/50 p-3`}
            >
              <div className="mb-1 flex items-center justify-between gap-2">
                <h2 className="text-[14.5px] font-bold tracking-[-0.01em] text-text">{st.name}</h2>
                <span className={`num rounded-full border px-2 py-px text-[12.5px] font-semibold ${items.length ? "border-accent/30 bg-accent-soft text-accent" : "border-line bg-panel text-mute"}`}>
                  {items.length}
                </span>
              </div>
              <p className="hint mb-3 text-[12.5px] leading-snug">{st.desc}</p>
              <ul className="space-y-2.5">
                {items.map((s) => (
                  <li key={s.id}>
                    <Link
                      href={`/app/strategies/${s.id}`}
                      className="group block rounded-[8px] border border-line bg-panel p-3.5 transition-[border-color,box-shadow,transform] duration-150 hover:border-accent/60 hover:shadow-sm active:scale-[0.99]"
                      style={{ boxShadow: "var(--shadow-control)" }}
                    >
                      <span className="block text-[14.5px] font-semibold leading-snug text-text group-hover:text-accent">{s.name}</span>
                      <span className="mt-2 flex flex-wrap gap-1">
                        <span className="chip !py-px !text-[12px]">{s.market}</span>
                        {s.instrument && <span className="chip !bg-panel !py-px !text-[12px]">{s.instrument}</span>}
                      </span>
                      <div className="num mt-2.5 grid grid-cols-3 gap-1.5 border-t border-line-soft pt-2 text-[12.5px]">
                        <div>
                          <span className="block text-mute">Sharpe</span>
                          <span className={`font-semibold ${(s.backtest.sharpe ?? 0) < 0 ? "text-loss" : "text-text"}`}>{num(s.backtest.sharpe)}</span>
                        </div>
                        <div>
                          <span className="block text-mute">PF</span>
                          <span className="font-semibold text-text">{pf(s.backtest.pf, s.backtest.pfInfinite)}</span>
                        </div>
                        <div>
                          <span className="block text-mute">DD</span>
                          <span className="font-semibold text-text">{pct(s.backtest.dd)}</span>
                        </div>
                      </div>
                      <span className="mt-2.5 block">
                        <GateBadge v={evaluateGates(s.validation, gates)} />
                      </span>
                    </Link>
                  </li>
                ))}
                {!items.length && (
                  <li className="rounded-[7px] border border-dashed border-line px-3 py-6 text-center text-[13px] text-mute">No strategies</li>
                )}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
