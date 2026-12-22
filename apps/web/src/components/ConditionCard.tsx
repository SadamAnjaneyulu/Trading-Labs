import type { EventStudy } from "@/lib/engine";
import { pct } from "@/lib/format";
import { conditionVerdict, horizonName } from "@/lib/runView";

export type ConditionResult = Omit<EventStudy, "fingerprint"> & {
  condition: string; instrument: string; bar: string; cost_pct: number | null; held_back: { first: string; last: string };
};

const move = (v: number | null) => (v == null ? "n/a" : `${v > 0 ? "+" : ""}${v.toFixed(3)}%`);
const tone = (v: number | null) => (v == null || v === 0 ? "" : v > 0 ? "text-gain" : "text-loss");

/** What followed a condition, horizon by horizon, against what follows the same time of day without it. */
export function ConditionCard({ r }: { r: ConditionResult }) {
  const v = conditionVerdict(r);
  const years = [...new Set(r.rows.flatMap((x) => x.years.map((y) => y.year)))].sort();
  return (
    <div className="mt-3 space-y-3">
      <p className="text-[15px]">
        <span className="font-semibold">{r.condition}</span> on {r.instrument}, {r.bar} bars. It held {r.events_flagged.toLocaleString("en-US")} times from {r.first_session} to {r.last_session} ({r.sessions} sessions).
      </p>
      <p className={`text-[15px] font-medium ${v.bad ? "text-caution" : "text-gain"}`}>{v.text}</p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Price move</th><th className="text-right">Difference</th>
              <th className="text-right" title="The chance of a difference at least this large if there were nothing there, multiplied by every try on this instrument">p after {r.tests} tries</th>
              <th className="text-right">Times</th><th className="text-right">Average after it</th><th className="text-right">Normal</th>
              <th className="text-right">Went up</th><th className="text-right">First half</th><th className="text-right">Second half</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={String(x.horizon)} className={x.lead ? "font-semibold" : ""}>
                <td>{horizonName(x.horizon)}</td>
                <td className={`num text-right ${tone(x.excess_pct)}`}>{move(x.excess_pct)}</td>
                <td className="num text-right">{x.p_adjusted == null ? "n/a" : x.p_adjusted >= 0.995 ? "1.00" : x.p_adjusted < 0.001 ? "<0.001" : x.p_adjusted.toFixed(3)}</td>
                <td className="num text-right">{x.events}</td>
                <td className="num text-right">{move(x.mean_pct)}</td>
                <td className="num text-right">{move(x.normal_pct)}</td>
                <td className="num text-right">{pct(x.up_pct)}</td>
                <td className="num text-right">{move(x.first_half_pct)}</td>
                <td className="num text-right">{move(x.second_half_pct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint max-w-[90ch]">
        Each move starts at the open of the bar after the condition showed. Normal is the move from the same time into the session on every day, and times whose windows overlap are counted once.
        p is the chance of a difference at least that large if there were nothing there, after every try on this instrument. A row is a lead only if p is under 0.05 and both halves point the same way.
        {r.cost_pct == null ? "" : ` One buy and sell costs about ${r.cost_pct.toFixed(3)}%, so a difference smaller than that cannot be traded.`} The days from {r.held_back.first} are held back and were not read.
      </p>
      {years.length > 1 && (
        <details>
          <summary className="cursor-pointer text-[14.5px] text-dim">Difference by year</summary>
          <div className="table-wrap mt-2">
            <table className="table">
              <thead><tr><th>Price move</th>{years.map((y) => <th key={y} className="text-right">{y}</th>)}</tr></thead>
              <tbody>
                {r.rows.map((x) => (
                  <tr key={String(x.horizon)}>
                    <td>{horizonName(x.horizon)}</td>
                    {years.map((y) => {
                      const found = x.years.find((z) => z.year === y);
                      return <td key={y} className={`num text-right ${tone(found?.excess_pct ?? null)}`}>{found ? `${move(found.excess_pct)} (${found.events})` : "none"}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
