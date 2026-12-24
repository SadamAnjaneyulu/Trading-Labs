import type { NseStored } from "@/lib/engine";
import { ErrorNote } from "./ui";

const FILES: [string, string][] = [
  ["fo", "Index futures and options, every strike"],
  ["participant_oi", "FII, DII, Pro, Client open positions"],
  ["participant_vol", "FII, DII, Pro, Client volumes"],
  ["equity", "Listed shares with delivery quantity"],
];

/** NSE's end of day files: what is stored, not the data itself. Admins only, as NSE's terms do not allow showing it to others. */
export function NseCoverage({ data, error }: { data: NseStored | null; error: string | null }) {
  if (!data) return <ErrorNote>{error}</ErrorNote>;
  const rows = FILES.map(([id, label]) => ({ id, label, ...(data.datasets[id] ?? { days: 0, first: null, last: null, bad: 0 }) }));
  if (!rows.some((r) => r.days)) return <p className="leading-relaxed text-dim">No NSE files stored yet.</p>;
  return (
    <>
      <div className="table-scroll overflow-auto rounded-[4px] border border-line">
        <table className="table">
          <thead><tr><th>File</th><th>Days stored</th><th>From</th><th>To</th><th>Could not be read</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.label}</td>
                <td className="num">{r.days.toLocaleString("en-US")}</td>
                <td className="num">{r.first ?? "none"}</td>
                <td className="num">{r.last ?? "none"}</td>
                <td className="num">{r.bad}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint mt-2">
        End of day files, so a day can only be used from the next session. Only admins see this. Read {data.as_of.slice(0, 16).replace("T", " ")} UTC.
      </p>
    </>
  );
}
