import Link from "next/link";
import { checksVerdict, examReady } from "@/lib/checks";
import { num, pct, pf } from "@/lib/format";
import { CheckTiles, doubts, Pane, REGIMES, STATUS_WORD, stressFigures, type ChecksView } from "./ChecksCard";
import { Verdict } from "./ui";

const TONE: Record<string, string> = { gain: "bg-gain", loss: "bg-loss", caution: "bg-caution", mute: "bg-line-strong" };
const TEXT: Record<string, string> = { gain: "text-gain", loss: "text-loss", caution: "text-caution", mute: "text-mute" };

/** One checked run read as a robustness report. Every figure is one the run stored. */
export function RobustnessView({ r, runId }: { r: ChecksView; runId: string }) {
  const m = r.report.metrics, exam = r.steps.at(-1), held = exam?.metrics, stress = r.steps.find((s) => s.key === "stress");
  const ready = examReady(r), line = checksVerdict(r);
  const ratio = held?.sharpe != null && m.sharpe ? (held.sharpe / m.sharpe) * 100 : null;
  const kpis = [
    { label: "Deflated Sharpe", value: num(r.report.dsr), foot: `after ${r.report.n_trials} ${r.report.n_trials === 1 ? "try" : "tries"}` },
    { label: "Overfit chance", value: r.report.pbo == null ? "n/a" : pct(r.report.pbo * 100, 0), foot: r.report.pbo == null ? "one version, nothing picked" : undefined, meter: r.report.pbo },
    { label: r.exam ? "Exam days Sharpe" : "Held back Sharpe", value: held ? num(held.sharpe) : "not opened", foot: held ? (ratio == null ? undefined : `${ratio.toFixed(0)}% of built on ${num(m.sharpe)}`) : `built on ${num(m.sharpe)}` },
    { label: "Final exam", value: !exam ? "n/a" : ready ? "your choice" : STATUS_WORD[exam.status], foot: `${r.held_back.first} to ${r.held_back.last}` },
  ];
  const costRows = [
    { name: "Costs as run", x: m },
    ...(stressFigures(r) ? [{ name: `Costs times ${r.stress_multiple || 2}`, x: { ...stressFigures(r)!, ...(stress?.metrics ?? {}) } }] : []),
  ];
  const pfTop = Math.max(1.5, ...costRows.map((c) => c.x.profit_factor ?? 0));
  const regimes = Object.entries(r.report.regimes?.rows ?? {});
  const groups = [["low_vol", "mid_vol", "high_vol"], ["trend_up", "trend_down"]];
  const share = (k: string) => {
    const g = groups.find((x) => x.includes(k)) ?? [];
    const sum = g.reduce((a, key) => a + Math.max(0, r.report.regimes?.rows?.[key]?.net_pnl ?? 0), 0);
    const v = r.report.regimes?.rows?.[k]?.net_pnl ?? 0;
    return sum > 0 ? (Math.max(0, v) / sum) * 100 : null;
  };
  const risks = doubts(r);
  return (
    <div className="@container space-y-4">
      <Verdict bad={line.bad}>{line.text}</Verdict>
      <CheckTiles r={r} label={false} action={<Link href={`/app/runs/${runId}`} className="btn btn-sm">Open the run</Link>} />

      <dl className="grid grid-cols-2 overflow-hidden rounded-[var(--r-pane)] border border-line bg-panel @3xl:grid-cols-4">
        {kpis.map((k) => (
          <div key={k.label} className="-mb-px -mr-px border-b border-r border-line px-4 py-3">
            <dt className="text-label text-dim">{k.label}</dt>
            <dd className="num mt-1 text-figure font-medium">{k.value}</dd>
            {k.meter != null && (
              <dd aria-hidden className="relative mt-2 h-1.5 rounded-full bg-raise">
                <span className={`absolute inset-y-0 left-0 rounded-full ${k.meter > 0.5 ? "bg-loss" : "bg-accent"}`} style={{ width: `${Math.min(100, k.meter * 100)}%` }} />
              </dd>
            )}
            {k.foot && <dd className="num mt-1 text-caption text-mute">{k.foot}</dd>}
          </div>
        ))}
      </dl>

      <div className="grid gap-4 @4xl:grid-cols-2">
        <Pane title="Cost stress" aside="profit factor, 1.00 marked">
          <ul className="space-y-3">
            {costRows.map(({ name, x }) => (
              <li key={name}>
                <div className="flex items-baseline justify-between gap-3 text-label">
                  <span className="text-dim">{name}</span>
                  <span className="num"><b className="font-medium">{pf(x.profit_factor, x.profit_factor_infinite)}</b><span className="text-mute"> PF, return </span><span className={(x.return_pct ?? 0) < 0 ? "text-loss" : "text-gain"}>{pct(x.return_pct, 2)}</span></span>
                </div>
                <div className="relative mt-1.5 h-3 rounded-[3px] bg-raise">
                  <span className={`absolute inset-y-0 left-0 rounded-[3px] ${(x.profit_factor ?? 0) > 1 ? "bg-gain" : "bg-loss"}`} style={{ width: `${Math.min(100, ((x.profit_factor_infinite ? pfTop : x.profit_factor ?? 0) / pfTop) * 100)}%` }} />
                  <span aria-hidden className="absolute -inset-y-1 w-px bg-text" style={{ left: `${(1 / pfTop) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <table className="table mt-4">
            <thead><tr><th></th><th className="text-right!">Sharpe</th><th className="text-right!">Win rate</th><th className="text-right!">Max DD</th><th className="text-right!">Trades</th></tr></thead>
            <tbody>
              {costRows.map(({ name, x }) => (
                <tr key={name}>
                  <td className="text-dim">{name}</td>
                  <td className="num">{num(x.sharpe)}</td>
                  <td className="num">{pct(x.win_rate)}</td>
                  <td className="num">{pct(x.max_drawdown_pct, 2)}</td>
                  <td className="num">{x.total_trades ?? "n/a"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Pane>
        <Pane title="Why this could be fake" aside={`${risks.filter((d) => d.tone === "loss" || d.tone === "caution").length} open`}>
          <ul className="-my-1 divide-y divide-line-soft">
            {risks.map((d) => (
              <li key={d.name} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-3 py-2">
                <span aria-hidden className={`h-3 w-1 self-center rounded-full ${TONE[d.tone]}`} />
                <span className="text-body"><b className="font-semibold">{d.name}</b> <span className="text-label text-dim">{d.line}</span></span>
                <span className={`num text-label font-medium ${TEXT[d.tone]}`}>{d.value}</span>
              </li>
            ))}
          </ul>
        </Pane>
      </div>

      {regimes.length > 0 && (
        <Pane title="By market state">
          <div className="-m-4 overflow-x-auto">
            <table className="table">
              <thead><tr><th>State</th><th className="text-right!">Trades</th><th className="text-right!">Win rate</th><th className="text-right!">PF</th><th className="text-right!">Net</th><th className="text-right!">Share of profit</th></tr></thead>
              <tbody>
                {regimes.map(([k, v]) => {
                  const sh = share(k);
                  return (
                    <tr key={k}>
                      <td>{REGIMES[k] ?? k}</td>
                      <td className="num">{v.total_trades}</td>
                      <td className="num">{pct(v.win_rate)}</td>
                      <td className="num">{pf(v.profit_factor, v.profit_factor_infinite)}</td>
                      <td className={`num ${v.net_pnl < 0 ? "text-loss" : ""}`}>{num(v.net_pnl)}</td>
                      <td className="num">
                        {sh == null ? "n/a" : <span className="inline-flex items-center justify-end gap-2">{sh.toFixed(0)}%<span aria-hidden className={`inline-block h-2 rounded-[2px] ${sh > 60 ? "bg-caution" : "bg-line-strong"}`} style={{ width: `${Math.max(2, sh * 0.8)}px` }} /></span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Pane>
      )}
    </div>
  );
}
