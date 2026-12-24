"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { brokerStatus, loadPortfolio } from "@/app/brokerActions";
import { BROKER_NAMES, type BrokerId, type BrokerStatus, type Holding, type Order, type Portfolio } from "@/lib/brokers/types";
import { Empty, ErrorNote, Kpi, SectionHead } from "./ui";

const money = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 4 });
const clock = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
const day = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });

const amount = (value: number | null) => (value === null ? "–" : money.format(value));
const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-gain" : "text-loss");
const signed = (value: number | null) => (value === null ? "–" : (value > 0 ? "+" : "") + money.format(value));
const Signed = ({ value }: { value: number | null }) => <span className={tone(value)}>{signed(value)}</span>;

/** "2026-12-24 09:31:05" as "24 Dec, 09:31:05". Anything else is shown as the broker wrote it. */
function orderTime(at: string) {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/.exec(at);
  return m ? `${day.format(new Date(`${m[1]}T00:00:00Z`))}, ${m[2]}` : at || "–";
}

/** How often one account is read again. ICICI allows 5,000 calls a day, shared with the live market pages. */
export const refreshEvery = (id: BrokerId) => (id === "icici" ? 60_000 : 15_000);
/** After a read that failed, a broker is left alone for longer before the next try. */
const AFTER_FAILURE = 60_000;

/** Totals over the rows that have both a cost and a price, so value, cost and profit describe the same shares. */
export function totals(holdings: Holding[]) {
  const priced = holdings.filter((h) => h.average !== null && h.last !== null);
  if (!priced.length) return { value: null, cost: null, pnl: null, left: holdings.length };
  const value = priced.reduce((sum, h) => sum + h.last! * h.quantity, 0);
  const cost = priced.reduce((sum, h) => sum + h.average! * h.quantity, 0);
  return { value, cost, pnl: value - cost, left: holdings.length - priced.length };
}

/** The sum of what is known. Null when nothing is, which is not the same as zero. */
export function sum(values: (number | null)[]) {
  const known = values.filter((v): v is number => v !== null);
  return { total: known.length || !values.length ? known.reduce((a, b) => a + b, 0) : null, left: values.length - known.length };
}

type Loaded = { portfolio?: Portfolio; error?: string; loading: boolean; at?: string };
type Account = { id: BrokerId; name: string; status: BrokerStatus; data: Loaded | undefined };
type Part = "holdings" | "positions" | "funds" | "orders";

/** One list across every account, with the broker's name on each row, and the accounts it could not be read from. */
function gather<K extends Part>(accounts: Account[], part: K) {
  type Row = NonNullable<Portfolio[K]>[number] & { broker: string };
  const rows: Row[] = [], unread: string[] = [], waiting: string[] = [];
  for (const a of accounts) {
    if (!a.data?.portfolio) (a.data?.error ? unread : waiting).push(a.name);
    else if (a.data.portfolio[part] === null) unread.push(a.name);
    else for (const row of a.data.portfolio[part]) rows.push({ ...row, broker: a.name } as Row);
  }
  return { rows, unread, waiting };
}

/** What a total leaves out, said next to it. */
function missing(unread: string[], waiting: string[], unpriced = 0) {
  const parts = [
    unpriced ? `${unpriced} without a price left out` : "",
    unread.length ? `${unread.join(", ")} not included` : "",
    waiting.length ? `still reading ${waiting.join(", ")}` : "",
  ].filter(Boolean);
  return parts.length ? `${parts.join(". ")}.` : undefined;
}

/** Says "none" only when every account has answered. */
function Nothing({ what, unread, waiting }: { what: string; unread: string[]; waiting: string[] }) {
  if (waiting.length) return <p className="hint">Reading {waiting.join(", ")}…</p>;
  if (unread.length) return <p className="hint">{unread.join(", ")}: {what} could not be read.</p>;
  return <p className="hint">No {what}.</p>;
}

type Column = [title: string, classes?: string];
/** On a phone the broker moves under the symbol, so the figures that matter fit sooner. */
const WIDE = "hidden sm:table-cell";

function Table({ label, head, width, children }: { label: string; head: Column[]; width: string; children: React.ReactNode }) {
  return (
    <div className="max-h-[420px] overflow-auto">
      <table aria-label={label} className={`w-full text-[14.5px] ${width}`}>
        <thead className="sticky top-0 bg-panel text-left text-mute">
          <tr>
            {head.map(([title, classes]) => <th key={title} scope="col" className={`py-1.5 pr-3 font-medium ${classes ?? ""}`}>{title}</th>)}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const Instrument = ({ symbol, extra, broker }: { symbol: string; extra: string[]; broker: string }) => (
  <th scope="row" className="py-1.5 pr-3 text-left font-medium">
    {symbol} <span className="font-normal text-mute">{extra.filter(Boolean).join(" · ")}</span>
    <span className="hint block font-normal sm:hidden">{broker}</span>
  </th>
);

function Lines({ label, rows }: { label: string; rows: (Holding & { broker: string })[] }) {
  return (
    <Table label={label} width="min-w-[480px]" head={[["Symbol"], ["Profit or loss", "text-right"], ["Quantity", "text-right"], ["Average cost", "text-right"], ["Last price", "text-right"], ["Broker", WIDE]]}>
      {rows.map((r, i) => (
        <tr key={`${r.broker}-${r.symbol}-${r.product}-${i}`} className="border-t border-line">
          <Instrument symbol={r.symbol} extra={[r.exchange, r.product]} broker={r.broker} />
          <td className="figure pr-3 text-right"><Signed value={r.pnl} /></td>
          <td className="figure pr-3 text-right">{count.format(r.quantity)}</td>
          <td className="figure pr-3 text-right">{amount(r.average)}</td>
          <td className="figure pr-3 text-right">{amount(r.last)}</td>
          <td className={`${WIDE} pr-3`}>{r.broker}</td>
        </tr>
      ))}
    </Table>
  );
}

function Orders({ rows }: { rows: (Order & { broker: string })[] }) {
  return (
    <Table label="Today's orders" width="min-w-[760px]" head={[["Symbol"], ["Status"], ["Side"], ["Filled / quantity", "text-right"], ["Order price", "text-right"], ["Filled at", "text-right"], ["Time (IST)"], ["Broker", WIDE]]}>
      {rows.map((o, i) => (
        <tr key={`${o.broker}-${o.id}-${i}`} className="border-t border-line align-top">
          <Instrument symbol={o.symbol} extra={[o.exchange, o.product, o.type]} broker={o.broker} />
          <td className={`py-1.5 pr-3 ${o.status.startsWith("Reject") ? "text-loss" : ""}`}>
            {o.status || "–"}
            {o.note && <span className="hint block w-[18ch] sm:w-[26ch]">{o.note}</span>}
          </td>
          <td className="py-1.5 pr-3">{o.side || "–"}</td>
          <td className="figure py-1.5 pr-3 text-right">{count.format(o.filled)} / {count.format(o.quantity)}</td>
          <td className="figure py-1.5 pr-3 text-right">{o.price === null ? "Market" : money.format(o.price)}</td>
          <td className="figure py-1.5 pr-3 text-right">{amount(o.average)}</td>
          <td className="figure py-1.5 pr-3 whitespace-nowrap">{orderTime(o.at)}</td>
          <td className={`${WIDE} py-1.5`}>{o.broker}</td>
        </tr>
      ))}
    </Table>
  );
}

export function PortfolioDesk({ initial }: { initial: BrokerStatus[] | null }) {
  const [list, setList] = useState(initial ?? []);
  const [data, setData] = useState<Partial<Record<BrokerId, Loaded>>>({});
  const [ended, setEnded] = useState<string | null>(null);
  const [auto, setAuto] = useState(true);
  const reading = useRef(new Set<BrokerId>());
  // When each account was last asked. Kept outside the drawn state so the timer never acts on a stale copy.
  const last = useRef<Partial<Record<BrokerId, { at: number; failed: boolean }>>>({});

  const read = useCallback(async (id: BrokerId) => {
    if (reading.current.has(id)) return;
    reading.current.add(id);
    const tried = { at: Date.now(), failed: false };
    last.current[id] = tried;
    setData((d) => ({ ...d, [id]: { ...d[id], loading: true } }));
    try {
      const result = await loadPortfolio(id);
      if (result.ok) {
        setList(result.data.statuses);
        setData((d) => ({ ...d, [id]: { loading: false, portfolio: result.data.portfolio ?? undefined, at: clock.format(new Date()) } }));
        if (result.data.statuses.find((s) => s.id === id)?.loggedInUntil) setEnded(null);
      } else {
        tried.failed = true;
        setData((d) => ({ ...d, [id]: { ...d[id], loading: false, error: result.error } }));
        // A refused login has ended on the server, so ask again for what is still connected.
        const now = await brokerStatus();
        if (now.ok) {
          setList(now.data);
          if (!now.data.find((s) => s.id === id)?.loggedInUntil) setEnded(result.error);
        }
      }
    } catch {
      tried.failed = true;
      setData((d) => ({ ...d, [id]: { ...d[id], loading: false, error: "Could not reach the server. Try again." } }));
    } finally {
      reading.current.delete(id);
    }
  }, []);

  const connected = list.filter((s) => s.loggedInUntil);
  // ICICI without its secret key only serves market prices, so it has no portfolio to ask for.
  const readable = connected.filter((s) => !(s.id === "icici" && !s.hasSecret));
  const ids = readable.map((s) => s.id).join(",");

  useEffect(() => {
    const wanted = (ids ? ids.split(",") : []) as BrokerId[];
    const tick = () => {
      for (const id of wanted) {
        const asked = last.current[id];
        if (!asked) void read(id);
        else if (auto && document.visibilityState === "visible" && Date.now() - asked.at >= (asked.failed ? AFTER_FAILURE : refreshEvery(id))) void read(id);
      }
    };
    tick();
    const timer = setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [ids, auto, read]);

  if (!initial) return <ErrorNote>Could not load your saved brokers. Reload the page.</ErrorNote>;

  const waitingLogin = list.filter((s) => s.saved && !s.loggedInUntil);
  const marketOnly = connected.length > readable.length;
  const accounts: Account[] = readable.map((s) => ({ id: s.id, name: BROKER_NAMES[s.id], status: s, data: data[s.id] }));
  const positions = gather(accounts, "positions"), holdings = gather(accounts, "holdings");
  const funds = gather(accounts, "funds"), orders = gather(accounts, "orders");

  const positionPnl = sum(positions.rows.map((p) => p.pnl));
  const held = totals(holdings.rows);
  const margin = accounts.map((a) => ({ name: a.name, value: a.data?.portfolio?.funds?.find((f) => f.label === "Margin in use")?.value ?? null }));
  const marginUsed = sum(margin.map((m) => m.value));
  const answered = (g: { rows: unknown[]; unread: string[]; waiting: string[] }) => accounts.length > g.unread.length + g.waiting.length;
  const notes = [...new Set(accounts.flatMap((a) => a.data?.portfolio?.notes ?? []))];
  const busy = accounts.some((a) => a.data?.loading);
  // After a failed read the last figures stay on the page, so they are named as old.
  const old = accounts.filter((a) => a.data?.error && a.data.portfolio).map((a) => `${a.name} as of ${a.data!.at} IST`);

  return (
    <div className="space-y-5">
      {ended && <ErrorNote>{ended}</ErrorNote>}
      {waitingLogin.length > 0 && (
        <section className="panel flex flex-wrap items-center gap-3" aria-label="Logins needed">
          <p className="mr-auto text-[14.5px]">
            {waitingLogin.map((s) => BROKER_NAMES[s.id]).join(", ")}: log in again to see {waitingLogin.length === 1 ? "this account" : "these accounts"}.
          </p>
          <Link className="btn btn-sm btn-primary" href="/app/brokers">Open Brokers</Link>
        </section>
      )}
      {marketOnly && <p className="hint">ICICI Direct is connected for market prices only. Add its secret key on <Link className="underline" href="/app/brokers">Brokers</Link> to see that account.</p>}

      {!accounts.length ? (
        !waitingLogin.length && (
          <section className="panel">
            <Empty title="No account to show yet" action={<Link className="btn btn-primary" href="/app/brokers">Connect a broker</Link>}>
              Connect a broker and its balance, P&amp;L and today&apos;s orders appear here.
            </Empty>
          </section>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-[14.5px]">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Update by itself while this tab is open
            </label>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => accounts.forEach((a) => void read(a.id))}>
              {busy ? "Reading…" : "Refresh now"}
            </button>
            <p className="hint">Every 15 seconds. ICICI Direct every 60.</p>
          </div>

          <section className="panel grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Totals">
            <Kpi label="Positions P&L" value={answered(positions) ? <Signed value={positionPnl.total} /> : "–"}
              note={missing(positions.unread, positions.waiting, positionPnl.left)} />
            <Kpi label="Holdings P&L" value={answered(holdings) ? <Signed value={holdings.rows.length ? held.pnl : 0} /> : "–"}
              note={missing(holdings.unread, holdings.waiting, held.left)} />
            <Kpi label="Holdings value" value={answered(holdings) ? amount(holdings.rows.length ? held.value : 0) : "–"}
              note={missing(holdings.unread, holdings.waiting, held.left)} />
            <Kpi label="Margin in use" value={answered(funds) ? amount(marginUsed.total) : "–"}
              note={marginUsed.left ? `${margin.filter((m) => m.value === null).map((m) => m.name).join(", ")} not included.` : undefined} />
          </section>

          <section className="panel" aria-label="Account balance">
            <SectionHead title="Account balance">As each broker names and reports it, in rupees.</SectionHead>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {accounts.map((a) => (
                <div key={a.id} className="min-w-0 space-y-2" role="group" aria-label={`${a.name} balance`}>
                  <p className="text-[15px] font-semibold">
                    {a.name} {a.status.account && <span className="font-normal text-mute">{a.status.account}</span>}
                  </p>
                  {a.data?.portfolio?.funds?.filter((f) => f.label !== "Margin in use").map((f) => <Kpi key={f.label} label={f.label} value={amount(f.value)} />)}
                  {a.data?.portfolio && a.data.portfolio.funds === null && <p className="hint">Balance could not be read.</p>}
                  <p className="hint">{a.data?.at ? `Read at ${a.data.at} IST.` : a.data?.error ? "Not read yet." : "Reading…"}</p>
                  {a.data?.error && <ErrorNote>{a.data.error} {a.data.portfolio && `Showing figures from ${a.data.at}.`}</ErrorNote>}
                </div>
              ))}
            </div>
          </section>

          {old.length > 0 && <p role="status" className="text-[14.5px] text-caution">Not up to date: {old.join(", ")}.</p>}
          {notes.map((note) => <p key={note} className="text-[14.5px] text-caution">{note}</p>)}

          <section className="panel space-y-3" aria-label="Positions">
            <SectionHead title="Positions">Open and closed today, with each broker&apos;s own P&amp;L.</SectionHead>
            {positions.rows.length ? <Lines label="Positions" rows={positions.rows} /> : <Nothing what="positions" unread={positions.unread} waiting={positions.waiting} />}
            {positions.rows.length > 0 && missing(positions.unread, positions.waiting) && <p className="hint">{missing(positions.unread, positions.waiting)}</p>}
          </section>

          <section className="panel space-y-3" aria-label="Orders">
            <SectionHead title="Today's orders">Every order in the account, wherever it was placed. A broker does not say which strategy sent it.</SectionHead>
            {orders.rows.length ? <Orders rows={[...orders.rows].sort((a, b) => b.at.localeCompare(a.at))} /> : <Nothing what="orders today" unread={orders.unread} waiting={orders.waiting} />}
            {orders.rows.length > 0 && missing(orders.unread, orders.waiting) && <p className="hint">{missing(orders.unread, orders.waiting)}</p>}
            {accounts.some((a) => a.id === "icici") && <p className="hint">ICICI Direct&apos;s list covers NSE and NFO. Its BSE orders are not shown.</p>}
          </section>

          <section className="panel space-y-3" aria-label="Holdings">
            <SectionHead title="Holdings">Shares held in the demat account.</SectionHead>
            {holdings.rows.length ? <Lines label="Holdings" rows={holdings.rows} /> : <Nothing what="holdings" unread={holdings.unread} waiting={holdings.waiting} />}
            {holdings.rows.length > 0 && missing(holdings.unread, holdings.waiting) && <p className="hint">{missing(holdings.unread, holdings.waiting)}</p>}
          </section>
        </>
      )}
    </div>
  );
}
