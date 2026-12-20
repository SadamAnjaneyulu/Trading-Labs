import { getGates } from "@/lib/data";
import { GatesClient } from "@/components/GatesClient";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Gates" };

const STEPS = [
  {
    name: "Discovery",
    body: "Search widely on development data only and log every grid with its combination count in the ledger. The best result was selected from the search, so it is a candidate, not evidence.",
  },
  {
    name: "Validation",
    body: "Freeze the rules. Run the null or Reality Check on the whole search, the deflated Sharpe with the true N, PBO, walk forward, cost and slippage stress, top trade concentration, and a frozen cross market test where the mechanism should transfer.",
  },
  {
    name: "Locked out of sample",
    body: "Look once at untouched data. Any change after seeing it marks the period contaminated, and it stops counting as independent evidence.",
  },
  {
    name: "Paper, then live",
    body: "Forward results only, with no edits after the fact. Compare forward Sharpe, profit factor and drawdown with the backtest before sizing up on a prop account.",
  },
];

export default async function Gates() {
  const gates = await getGates();
  return (
    <>
      <PageHeader section="Validation" title="Gates">
        The pass marks every strategy is held to. A strategy reads as passing only when each gate you set has evidence that clears
        it. Leave a threshold empty to switch that gate off. Missing evidence counts as untested, never as a pass.
      </PageHeader>
      <GatesClient init={gates} />
      <h2 className="mb-1 mt-10 text-[15px] font-semibold">How evidence is gathered</h2>
      <p className="hint mb-5">The order that keeps each test independent of the last.</p>
      <ol className="grid gap-x-10 gap-y-6 md:grid-cols-2">
        {STEPS.map((s, i) => (
          <li key={s.name} className="border-t border-line pt-4">
            <h2 className="font-semibold">
              <span className="num mr-2 text-[13px] text-accent">Step {i + 1}</span>
              {s.name}
            </h2>
            <p className="mt-1 leading-relaxed text-dim">{s.body}</p>
          </li>
        ))}
      </ol>
    </>
  );
}
