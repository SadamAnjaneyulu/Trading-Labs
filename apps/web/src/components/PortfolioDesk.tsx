"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { brokerStatus, loadPortfolio } from "@/app/brokerActions";
import { BROKER_NAMES, type BrokerId, type BrokerStatus, type Holding, type Portfolio } from "@/lib/brokers/types";
import { logIn } from "./brokerLogin";
import { GUIDES } from "./BrokerDesk";
import { Lines, Orders, rejected, type OrderView } from "./portfolio/Blotter";
import { ConnectList } from "./portfolio/Brokers";
import { amount, clock, money, Signed, signed, tone } from "./portfolio/format";
import { extremes, PnlCurve, usePnlHistory } from "./portfolio/PnlCurve";
import { ErrorNote } from "./ui";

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

type Loaded = { portfolio?: Portfolio; error?: string; loading: boolean; at?: string; ms?: number };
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
  if (waiting.length) return <p className="hint py-4">Reading {waiting.join(", ")}…</p>;
  if (unread.length) return <p className="hint py-4">{unread.join(", ")}: {what} could not be read.</p>;
  return <p className="hint py-4">No {what}.</p>;
}

const Stat = ({ label, children, note }: { label: string; children: React.ReactNode; note?: string }) => (
  <div className="min-w-0">
    <dt className="text-[13.5px] text-mute">{label}</dt>
    <dd className="figure text-[17px] font-semibold">{children}</dd>
    {note && <dd className="hint">{note}</dd>}
  </div>
);

/** One broker's money: what can be used, and how much of it is tied up. */
function Funds({ account }: { account: Account }) {
  const funds = account.data?.portfolio?.funds;
  const main = funds?.find((f) => f.label !== "Margin in use");
  const used = funds?.find((f) => f.label === "Margin in use")?.value;
  // A share is only meaningful where the main figure is what is left to trade with.
  const share = main?.label === "Available to trade" && used !== undefined && used >= 0 && main.value >= 0 && used + main.value > 0
    ? Math.round((used / (used + main.value)) * 100) : null;
  return (
    <div role="group" aria-label={`${account.name} balance`} className="space-y-2 border-b border-line-soft pb-4 last:border-b-0 last:pb-0">
      <p className="flex items-baseline justify-between gap-3 text-[14.5px]">
        <span className="font-semibold">{account.name} <span className="font-normal text-mute">{account.status.account}</span></span>
        <span className="figure text-[13px] text-mute">{account.data?.at ?? (account.data?.error ? "Not read" : "Reading…")}</span>
      </p>
      {main && (
        <p>
          <span className="figure text-[26px] font-bold leading-tight">₹{money.format(main.value)}</span>
          <span className="block text-[13.5px] text-mute">{main.label}</span>
        </p>
      )}
      {used !== undefined && (
        <div>
          {share !== null && (
            <div role="meter" aria-label={`${account.name} margin in use`} aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-raise">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${share}%` }} />
            </div>
          )}
          <p className="mt-1 text-[13.5px] text-dim">Margin in use <span className="figure">₹{money.format(used)}</span>{share !== null && ` (${share}%)`}</p>
        </div>
      )}
      {funds?.filter((f) => f !== main && f.label !== "Margin in use").map((f) => (
        <p key={f.label} className="flex justify-between gap-3 text-[13.5px] text-dim"><span>{f.label}</span><span className="figure">₹{money.format(f.value)}</span></p>
      ))}
      {account.data?.portfolio && funds === null && <p className="hint">Balance could not be read.</p>}
      {account.data?.error && <ErrorNote>{account.data.error} {account.data.portfolio && `Showing figures from ${account.data.at}.`}</ErrorNote>}
    </div>
  );
}

type Tab = "positions" | "orders" | "holdings";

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
        // Taken outside the updater, which React may run again on a later render; a time that moved would loop.
        const ms = Date.now(), at = clock.format(ms);
        setData((d) => ({ ...d, [id]: { loading: false, portfolio: result.data.portfolio ?? undefined, at, ms } }));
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

  const [opening, setOpening] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  async function login(id: BrokerId) {
    setOpening(true);
    setLoginError(null);
    const result = await logIn(id, GUIDES[id].login === "saved");
    if (result.statuses) {
      setList(result.statuses);
      setEnded(null);
      // Read the account afresh, whatever happened before the login.
      delete last.current[id];
    }
    if (result.error) setLoginError(result.error);
    setOpening(false);
  }

  const [tab, setTab] = useState<Tab>("positions");
  const [view, setView] = useState<OrderView>("all");

  const waitingLogin = list.filter((s) => s.saved && !s.loggedInUntil);
  const marketOnly = connected.length > readable.length;
  const accounts: Account[] = readable.map((s) => ({ id: s.id, name: BROKER_NAMES[s.id], status: s, data: data[s.id] }));
  const positions = gather(accounts, "positions"), holdings = gather(accounts, "holdings"), orders = gather(accounts, "orders");

  const positionPnl = sum(positions.rows.map((p) => p.pnl));
  const answered = (g: { unread: string[]; waiting: string[] }) => accounts.length > g.unread.length + g.waiting.length;
  const total = answered(positions) ? positionPnl.total : null;
  const openPnl = sum(positions.rows.filter((p) => p.quantity !== 0).map((p) => p.pnl));
  const closedPnl = sum(positions.rows.filter((p) => p.quantity === 0).map((p) => p.pnl));
  const held = totals(holdings.rows);

  // A point goes on the line only when every account's latest read worked, so a failed read is never a fall in P&L.
  const whole = positions.rows.length > 0 && !positions.unread.length && !positions.waiting.length && accounts.every((a) => !a.data?.error);
  const india = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const historyKey = accounts.length ? `${india}|${accounts.map((a) => `${a.id}:${a.status.account || a.status.masked}`).join("|")}` : "";
  const history = usePnlHistory(historyKey, whole ? positionPnl.total : null, Math.max(0, ...accounts.map((a) => a.data?.ms ?? 0)));
  const range = extremes(history);

  // The phone shows the balance below the tables, so with one account its money left is repeated next to the P&L.
  // Balances are never added together: brokers report different things.
  const funds = accounts.length === 1 ? accounts[0].data?.portfolio?.funds : undefined;
  const free = funds?.find((f) => f.label === "Available to trade")?.value;
  const used = funds?.find((f) => f.label === "Margin in use")?.value;

  const notes = [...new Set(accounts.flatMap((a) => a.data?.portfolio?.notes ?? []))];
  const busy = accounts.some((a) => a.data?.loading);
  const read_at = accounts.map((a) => a.data?.at).filter(Boolean).sort().pop();
  // After a failed read the last figures stay on the page, so they are named as old.
  const old = accounts.filter((a) => a.data?.error && a.data.portfolio).map((a) => `${a.name} as of ${a.data!.at} IST`);
  const refused = orders.rows.filter(rejected).sort((a, b) => b.at.localeCompare(a.at));
  const failed = refused.filter((o) => /reject|fail/i.test(o.status));
  // Open positions first; the order stays put between updates so rows do not jump under the eye.
  const placed = [...positions.rows].sort((a, b) => Number(a.quantity === 0) - Number(b.quantity === 0));
  const tabs: [Tab, string, number][] = [["positions", "Positions", positions.rows.length], ["orders", "Orders", orders.rows.length], ["holdings", "Holdings", holdings.rows.length]];

  if (!initial) return <ErrorNote>Could not load your saved brokers. Reload the page.</ErrorNote>;

  return (
    <div className="space-y-4">
      {ended && <ErrorNote>{ended}</ErrorNote>}
      {loginError && <ErrorNote>{loginError}</ErrorNote>}
      {accounts.length > 0 && waitingLogin.length > 0 && (
        <section className="panel flex flex-wrap items-center gap-2" aria-label="Logins needed">
          <p className="mr-auto text-[14.5px]">Not included until you log in: {waitingLogin.map((s) => BROKER_NAMES[s.id]).join(", ")}.</p>
          {waitingLogin.map((s) => GUIDES[s.id].login
            ? <button key={s.id} type="button" className="btn btn-sm btn-primary" disabled={opening} onClick={() => void login(s.id)}>Log in to {BROKER_NAMES[s.id]}</button>
            : <Link key={s.id} className="btn btn-sm" href={`/app/brokers#${s.id}`}>Reconnect {BROKER_NAMES[s.id]}</Link>)}
        </section>
      )}
      {marketOnly && accounts.length > 0 && <p className="hint">ICICI Direct is connected for market prices only. Add its secret key on <Link className="underline" href="/app/brokers#icici">Brokers</Link> to see that account.</p>}

      {!accounts.length ? (
        <ConnectList list={list} busy={opening} onLogin={(id) => void login(id)} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-[9px] border border-line bg-panel px-3.5 py-2 sm:gap-3" style={{ boxShadow: "var(--shadow-panel)" }}>
            <p className="mr-auto flex min-w-0 items-center gap-2 text-[13.5px] text-dim">
              <span aria-hidden className={`size-2 shrink-0 rounded-full ${auto && !old.length ? "animate-pulse bg-gain" : "bg-mute"}`} />
              <span className="figure">
                <span className="max-sm:hidden">{auto ? `Updating every ${accounts.every((a) => a.id === "icici") ? "60" : "15"} s${accounts.length > 1 && accounts.some((a) => a.id === "icici") ? " (ICICI 60 s)" : ""}${read_at ? ". " : ""}` : "Updates paused. "}</span>
                {!auto && <span className="sm:hidden">Paused. </span>}
                {read_at ? `Last read ${read_at} IST` : "Reading…"}
              </span>
            </p>
            <button type="button" className="btn btn-sm" onClick={() => setAuto(!auto)}>{auto ? "Pause" : "Resume"}</button>
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => accounts.forEach((a) => void read(a.id))}>{busy ? "Reading…" : "Refresh"}</button>
          </div>
          {old.length > 0 && <p role="status" className="text-[14.5px] text-caution">Not up to date: {old.join(", ")}.</p>}
          {notes.map((note) => <p key={note} className="text-[14.5px] text-caution">{note}</p>)}

          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:grid-rows-[auto_1fr]">
            <section className="panel min-w-0 space-y-4 lg:col-start-1 lg:row-start-1" aria-label="Profit and loss">
              <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
                <div>
                  <h2 className="text-[13.5px] font-semibold tracking-[0.015em] text-dim">Positions P&amp;L</h2>
                  <p className={`figure text-[42px] font-bold leading-[1.05] tracking-[-0.025em] md:text-[54px] ${tone(total)}`}>{total === null ? "–" : signed(total)}</p>
                </div>
                <dl className="flex flex-wrap gap-x-7 gap-y-2">
                  <Stat label="Open positions">{answered(positions) ? <Signed value={openPnl.total} /> : "–"}</Stat>
                  <Stat label="Closed positions">{answered(positions) ? <Signed value={closedPnl.total} /> : "–"}</Stat>
                  {free !== undefined && (
                    <div className="lg:hidden">
                      <Stat label="Available to trade" note={used !== undefined && used >= 0 && free >= 0 && used + free > 0 ? `${Math.round((used / (used + free)) * 100)}% margin in use` : undefined}>₹{money.format(free)}</Stat>
                    </div>
                  )}
                </dl>
              </div>
              {missing(positions.unread, positions.waiting, positionPnl.left) && <p className="hint">{missing(positions.unread, positions.waiting, positionPnl.left)}</p>}
              {(history.length > 0 || positions.rows.length > 0) && <PnlCurve points={history} />}
              {range && history.length > 1 && (
                <dl className="grid grid-cols-3 gap-3 border-t border-line-soft pt-3">
                  <Stat label="Highest seen"><span className={tone(range.high)}>{signed(range.high)}</span></Stat>
                  <Stat label="Lowest seen"><span className={tone(range.low)}>{signed(range.low)}</span></Stat>
                  <Stat label="Down from high"><span className={tone(range.fromHigh)}>{signed(range.fromHigh)}</span></Stat>
                </dl>
              )}
            </section>

            <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-2">
            {failed.length > 0 && (
              <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[9px] border border-loss/35 border-l-[3px] border-l-loss bg-loss-soft px-4 py-3">
                <p className="mr-auto min-w-0 text-[14.5px]">
                  <b className="font-semibold text-loss">{failed.length === 1 ? "1 order rejected" : `${failed.length} orders rejected`}.</b>{" "}
                  {failed[0].side} {failed[0].symbol}{failed[0].note && `: ${failed[0].note}`}
                </p>
                <button type="button" className="btn btn-sm" onClick={() => { setTab("orders"); setView("rejected"); }}>Show</button>
              </div>
            )}

            <section className="panel min-w-0 !pt-2" aria-label="Account activity">
              <div role="tablist" aria-label="Account activity" className="mb-3 flex gap-2 border-b border-line">
                {tabs.map(([id, title, n]) => (
                  <button key={id} type="button" role="tab" id={`tab-${id}`} aria-selected={tab === id} aria-controls="activity" onClick={() => setTab(id)}
                    className={`relative -mb-px cursor-pointer px-3 py-3 text-[14.5px] font-semibold transition-colors ${tab === id ? "text-accent" : "text-mute hover:text-text"}`}>
                    {title} <span className={`figure ml-1 rounded-full px-2 py-0.5 text-[12.5px] ${tab === id ? "bg-accent-soft text-accent" : "bg-raise text-dim"}`}>{n}</span>
                    {tab === id && <span aria-hidden className="absolute inset-x-2 bottom-0 h-[2px] rounded-t-full bg-accent" />}
                  </button>
                ))}
              </div>
              <div id="activity" role="tabpanel" aria-labelledby={`tab-${tab}`} className="max-h-[560px] overflow-auto">
                {tab === "positions" && (positions.rows.length ? <Lines label="Positions" rows={placed} direction /> : <Nothing what="positions" unread={positions.unread} waiting={positions.waiting} />)}
                {tab === "orders" && (orders.rows.length
                  ? <Orders rows={[...orders.rows].sort((a, b) => b.at.localeCompare(a.at))} view={view} onView={setView} />
                  : <Nothing what="orders today" unread={orders.unread} waiting={orders.waiting} />)}
                {tab === "holdings" && (holdings.rows.length ? <Lines label="Holdings" rows={holdings.rows} direction={false} /> : <Nothing what="holdings" unread={holdings.unread} waiting={holdings.waiting} />)}
              </div>
              {tab === "positions" && positions.rows.length > 0 && missing(positions.unread, positions.waiting) && <p className="hint mt-3">{missing(positions.unread, positions.waiting)}</p>}
              {tab === "orders" && (
                <p className="hint mt-3">
                  Every order in the account, wherever it was placed. A broker does not say which strategy sent it.
                  {accounts.some((a) => a.id === "icici") && " ICICI Direct's list covers NSE and NFO; its BSE orders are not shown."}
                </p>
              )}
              {tab === "holdings" && holdings.rows.length > 0 && missing(holdings.unread, holdings.waiting) && <p className="hint mt-3">{missing(holdings.unread, holdings.waiting)}</p>}
            </section>
            </div>

            <section className="panel min-w-0 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1" aria-label="Account balance">
              <div className="space-y-4">{accounts.map((a) => <Funds key={a.id} account={a} />)}</div>
              <dl className="grid grid-cols-2 gap-3 border-t border-line pt-4">
                <Stat label="Holdings value" note={missing(holdings.unread, holdings.waiting, held.left)}>
                  {answered(holdings) ? `₹${amount(holdings.rows.length ? held.value : 0)}` : "–"}
                </Stat>
                <Stat label="Holdings P&L">{answered(holdings) ? <Signed value={holdings.rows.length ? held.pnl : 0} /> : "–"}</Stat>
              </dl>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
