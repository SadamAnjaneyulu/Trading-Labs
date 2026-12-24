import Link from "next/link";
import { BROKER_NAMES, type BrokerId, type BrokerStatus } from "@/lib/brokers/types";
import { GUIDES } from "../BrokerDesk";

/** What one tap does for a broker that is not giving this page an account. */
function Action({ status, busy, onLogin }: { status: BrokerStatus; busy: boolean; onLogin: (id: BrokerId) => void }) {
  const { id } = status;
  const name = BROKER_NAMES[id];
  const href = `/app/brokers#${id}`;
  if (status.loggedInUntil) return <Link className="btn btn-sm" href={href} aria-label={`Add the secret key for ${name}`}>Add secret key</Link>;
  if (status.saved && GUIDES[id].login) {
    return <button type="button" className="btn btn-sm btn-primary" aria-label={`Log in to ${name}`} disabled={busy} onClick={() => onLogin(id)}>Log in</button>;
  }
  return <Link className="btn btn-sm" href={href} aria-label={`${status.saved ? "Reconnect" : "Connect"} ${name}`}>{status.saved ? "Reconnect" : "Connect"}</Link>;
}

/** The page before there is any account to show: every broker, what it asks of the user, and one tap to start. */
export function ConnectList({ list, busy, onLogin }: { list: BrokerStatus[]; busy: boolean; onLogin: (id: BrokerId) => void }) {
  // Brokers already set up come first: they are the ones waiting for today's login.
  const rows = [...list].sort((a, b) => Number(b.saved) - Number(a.saved));
  const returning = list.some((s) => s.saved && !s.loggedInUntil);
  return (
    <section className="panel min-w-0" aria-label="Your brokers">
      <h2 className="text-[21px] font-bold leading-snug">{returning ? "Log in to see today" : "Connect a broker to see your day here"}</h2>
      <p className="mt-1 max-w-[62ch] text-[15px] leading-relaxed text-dim">
        Positions P&amp;L through the day, balance and margin in use, and every order with the reason when one is rejected.
        Broker connections are read only.
      </p>
      <ul className="mt-4 divide-y divide-line-soft border-t border-line">
        {rows.map((s) => (
          <li key={s.id} className="flex items-center gap-3 py-3">
            <div className="mr-auto min-w-0">
              <p className="text-[16px] font-semibold">
                {BROKER_NAMES[s.id]}
                {s.saved && !s.loggedInUntil && <span className="ml-2 text-[13.5px] font-medium text-caution">{s.problem ? "Needs attention" : "Logged out"}</span>}
                {s.loggedInUntil && <span className="ml-2 text-[13.5px] font-medium text-mute">Market prices only</span>}
              </p>
              <p className="text-[13.5px] leading-snug text-mute">{s.loggedInUntil ? "Add its secret key to see this account here." : s.problem || GUIDES[s.id].effort}</p>
            </div>
            <Action status={s} busy={busy} onLogin={onLogin} />
          </li>
        ))}
      </ul>
    </section>
  );
}
