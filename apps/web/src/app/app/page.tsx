import Link from "next/link";
import { auth } from "@/auth";
import { agentReady, isAdminEmail } from "@/lib/admin";
import { getGates, listSearchRuns, listStrategies, weekOfRuns } from "@/lib/data";
import { IdeaBox } from "@/components/IdeaBox";
import { StrategyTable } from "@/components/StrategyTable";
import { DeskView } from "@/components/DeskView";
import { DeskTape } from "@/components/DeskTape";
import { DeskSessions } from "@/components/DeskSessions";

export const metadata = { title: "Desk" };

const START = [
  { href: "/app/gates", title: "Set your pass marks" },
  { href: "/app/strategies/new", title: "Test your first idea" },
  { href: "/app/lab", title: "Measure trades you already have" },
];

export default async function Overview() {
  const [session, rows, gates, runs, week] = await Promise.all([auth(), listStrategies(), getGates(), listSearchRuns(1), weekOfRuns()]);
  const agent = agentReady() && isAdminEmail(session?.user?.email);
  return (
    <div className="space-y-8">
      <DeskView rows={rows} week={week} ledger={runs.rows.slice(0, 6)} now={new Date()} tape={<DeskTape />} sessions={<DeskSessions />} idea={<IdeaBox agent={agent} />} />
      {rows.length === 0 ? (
        <section aria-labelledby="start" className="panel">
          <h2 id="start" className="panel-title">Set up your desk</h2>
          <ul className="grid gap-6 md:grid-cols-3">
            {START.map((s) => (
              <li key={s.href}><Link href={s.href} className="text-lead font-semibold text-accent hover:underline">{s.title}</Link></li>
            ))}
          </ul>
        </section>
      ) : (
        <section aria-labelledby="recent">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 id="recent" className="text-heading font-semibold">Strategies changed lately</h2>
            <Link href="/app/strategies" className="text-body font-medium text-accent hover:underline">All strategies</Link>
          </div>
          <StrategyTable rows={rows.slice(0, 8)} gates={gates} />
        </section>
      )}
    </div>
  );
}
