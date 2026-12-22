"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { brokerStatus, connectBroker, disconnectBroker, loadPortfolio, saveBrokerKeys, startBrokerLogin } from "@/app/brokerActions";
import { BROKER_IDS, type BrokerId, type BrokerStatus, type Holding, type Portfolio } from "@/lib/brokers/types";
import { ErrorNote, Kpi, Saved } from "./ui";

type Guide = {
  name: string;
  /** Where the user gets the values, and what to expect. */
  steps: string[];
  link: { href: string; label: string };
  keys?: { key: string; secret: string; secretOptional?: boolean };
  /** A value the user pastes to start today's login. */
  paste?: string;
  login?: "redirect" | "saved";
};

export const GUIDES: Record<BrokerId, Guide> = {
  zerodha: {
    name: "Zerodha",
    steps: [
      "Create an app on Kite Connect with your own Zerodha account. The free Personal plan reads holdings and positions.",
      "Set the app's redirect URL to the address below.",
      "Save the key and secret here, then log in. Zerodha ends the login at 6 AM each day.",
    ],
    link: { href: "https://developers.kite.trade", label: "Kite Connect apps" },
    keys: { key: "API key", secret: "API secret" },
    login: "redirect",
  },
  upstox: {
    name: "Upstox",
    steps: [
      "Create an app in Upstox developer settings.",
      "Set the app's redirect URL to the address below.",
      "Save the key and secret here, then log in. Upstox ends the login at 3:30 AM each day.",
    ],
    link: { href: "https://account.upstox.com/developer/apps", label: "Upstox apps" },
    keys: { key: "API key", secret: "API secret" },
    login: "redirect",
  },
  dhan: {
    name: "Dhan",
    steps: [
      "On Dhan Web, open your profile and create an access token.",
      "Paste it here. It works for up to 24 hours, then paste a new one.",
      "Current prices need Dhan's paid Data API plan. Without it you see quantity and cost.",
    ],
    link: { href: "https://web.dhan.co", label: "Dhan Web" },
    paste: "Access token",
  },
  groww: {
    name: "Groww",
    steps: [
      "Create an API key and secret on Groww. It needs Groww's trading API plan.",
      "Approve the key on Groww each day.",
      "Save the key and secret here, then log in.",
    ],
    link: { href: "https://groww.in/trade-api/api-keys", label: "Groww API keys" },
    keys: { key: "API key", secret: "API secret" },
    login: "saved",
  },
  icici: {
    name: "ICICI Direct",
    steps: [
      "Register an app on ICICI's Breeze API portal with the redirect URL below.",
      "Save the app key here. Add the secret key to see your portfolio. Live market data works without it.",
      "Log in each day. If ICICI does not bring you back, paste the API session from its address bar.",
    ],
    link: { href: "https://api.icicidirect.com/apiuser/home", label: "Breeze API portal" },
    keys: { key: "App key", secret: "Secret key", secretOptional: true },
    paste: "API session",
    login: "redirect",
  },
};

const money = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 4 });
const when = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const amount = (value: number | null) => (value === null ? "–" : money.format(value));
const tone = (value: number | null) => (value === null || value === 0 ? "" : value > 0 ? "text-gain" : "text-loss");
const signed = (value: number | null) => (value === null ? "–" : (value > 0 ? "+" : "") + money.format(value));

/** Totals over the rows that have both a cost and a price, so value, cost and profit describe the same shares. */
export function totals(holdings: Holding[]) {
  const priced = holdings.filter((h) => h.average !== null && h.last !== null);
  if (!priced.length) return { value: null, cost: null, pnl: null, left: holdings.length };
  const value = priced.reduce((sum, h) => sum + h.last! * h.quantity, 0);
  const cost = priced.reduce((sum, h) => sum + h.average! * h.quantity, 0);
  return { value, cost, pnl: value - cost, left: holdings.length - priced.length };
}

function Rows({ caption, rows }: { caption: string; rows: Holding[] }) {
  if (!rows.length) return <p className="hint">No {caption.toLowerCase()}.</p>;
  return (
    <div className="max-h-[420px] overflow-auto">
      <table className="w-full min-w-[520px] text-[14.5px]">
        <caption className="mb-1.5 text-left text-[14.5px] font-semibold">{caption}</caption>
        <thead className="text-left text-mute">
          <tr>
            {["Symbol", "Quantity", "Average cost", "Last price", "Profit or loss"].map((h, i) => (
              <th key={h} scope="col" className={`py-1.5 font-medium ${i ? "text-right" : ""}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={`${r.symbol}-${r.product}-${i}`} className="border-t border-line">
              <th scope="row" className="py-1.5 pr-3 text-left font-medium">
                {r.symbol} <span className="font-normal text-mute">{[r.exchange, r.product].filter(Boolean).join(" · ")}</span>
              </th>
              <td className="figure text-right">{count.format(r.quantity)}</td>
              <td className="figure text-right">{amount(r.average)}</td>
              <td className="figure text-right">{amount(r.last)}</td>
              <td className={`figure text-right ${tone(r.pnl)}`}>{signed(r.pnl)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Loaded = { portfolio?: Portfolio; error?: string; loading: boolean; at?: string };

function Account({ status, data, onRefresh, onDisconnect, busy }: {
  status: BrokerStatus; data: Loaded | undefined; onRefresh: () => void; onDisconnect: () => void; busy: boolean;
}) {
  const guide = GUIDES[status.id];
  const p = data?.portfolio;
  const t = p?.holdings ? totals(p.holdings) : null;
  const [watch, setWatch] = useState(false);
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  const marketOnly = status.id === "icici" && !status.hasSecret;
  useEffect(() => {
    if (!watch || busy || data?.loading || data?.error || marketOnly) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible" && Date.parse(status.loggedInUntil!) > Date.now()) refresh.current();
    }, 60_000);
    return () => clearInterval(timer);
  }, [watch, busy, data?.loading, data?.error, marketOnly, status.loggedInUntil]);
  return (
    <section className="panel space-y-4" aria-label={`${guide.name} portfolio`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="panel-title mb-0">{guide.name}{status.account && <span className="font-normal text-mute"> {status.account}</span>}</h2>
          <p className="hint">
            Logged in until {when.format(new Date(status.loggedInUntil!))} IST{data?.at ? `. Read at ${data.at}.` : "."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status.id === "icici" && <Link className="btn btn-sm" href="/app/markets">Open Markets</Link>}
          {!marketOnly && <label className="flex items-center gap-2 text-xs text-dim">
            <input type="checkbox" checked={watch} onChange={e => setWatch(e.target.checked)}/>Refresh every minute
          </label>}
          {!marketOnly && <button type="button" className="btn btn-sm" onClick={onRefresh} disabled={busy || data?.loading}>{data?.loading ? "Reading…" : "Refresh"}</button>}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onDisconnect} disabled={busy}>Disconnect</button>
        </div>
      </div>
      {data?.error && <ErrorNote>{data.error} {p && "Showing the previous snapshot."} {watch && "Auto-refresh suspended until a successful refresh."}</ErrorNote>}
      {p?.notes.map((note) => <p key={note} className="text-[14.5px] text-caution">{note}</p>)}
      {(t || p?.funds?.length) ? (
        <div className="grid gap-3 sm:grid-cols-3">
          {t && <Kpi label="Holdings value" value={amount(t.value)} note={t.left ? `${t.left} without a price left out` : undefined} />}
          {t && <Kpi label="Cost of those holdings" value={amount(t.cost)} />}
          {t && <Kpi label="Holdings profit or loss" value={<span className={tone(t.pnl)}>{signed(t.pnl)}</span>} />}
          {p?.funds?.map((f) => <Kpi key={f.label} label={f.label} value={amount(f.value)} />)}
        </div>
      ) : null}
      {p?.holdings && <Rows caption="Holdings" rows={p.holdings} />}
      {p?.positions && <Rows caption="Positions" rows={p.positions} />}
      {p?.positions && p.positions.length > 0 && <p className="hint">Positions and P&amp;L are account totals. The broker snapshot does not identify which strategy placed each order.</p>}
    </section>
  );
}

function Connect({ status, redirect, busy, onSave, onLogin, onPaste, onDisconnect }: {
  status: BrokerStatus; redirect: string; busy: boolean;
  onSave: (keys: { key: string; secret: string }) => void;
  onLogin: () => void;
  onPaste: (value: string) => void;
  onDisconnect: () => void;
}) {
  const guide = GUIDES[status.id];
  const [editing, setEditing] = useState(false);
  const live = !!status.loggedInUntil;
  const showKeys = !!guide.keys && (!status.saved || editing);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    onSave({ key: String(fields.get("key") ?? "").trim(), secret: String(fields.get("secret") ?? "").trim() });
    form.reset();
    setEditing(false);
  }
  function paste(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "").trim();
    form.reset();
    if (value) onPaste(value);
  }

  return (
    <section className="panel min-w-0 space-y-3" aria-label={`Connect ${guide.name}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="panel-title mb-0">{guide.name}</h3>
        <span className={`chip ${live ? "text-gain" : status.saved ? "text-caution" : ""}`}>
          {live ? "Connected" : status.saved ? "Log in needed" : "Not connected"}
        </span>
      </div>
      <details open={!status.saved}>
        <summary className="hint cursor-pointer">How to connect</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[14.5px] text-dim">
          {guide.steps.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <p className="mt-2 text-[14.5px]">
          <a className="underline" href={guide.link.href} target="_blank" rel="noreferrer">{guide.link.label}</a>
        </p>
        {guide.login === "redirect" && (
          <p className="hint mt-2">Redirect URL: <code className="break-all text-text">{redirect}</code></p>
        )}
      </details>

      {status.saved && guide.keys && !editing && (
        <p className="hint">
          {guide.keys.key} {status.masked} saved{guide.keys.secretOptional && !status.hasSecret ? " without the secret key" : ""}.{" "}
          <button type="button" className="underline" onClick={() => setEditing(true)}>Change</button>
        </p>
      )}
      {showKeys && (
        <form onSubmit={save} className="space-y-2" autoComplete="off">
          <label className="block">
            <span className="field">{guide.keys!.key}</span>
            <input className="input w-full" name="key" type="password" autoComplete="off" required />
          </label>
          <label className="block">
            <span className="field">{guide.keys!.secret}{guide.keys!.secretOptional ? " (optional)" : ""}</span>
            <input className="input w-full" name="secret" type="password" autoComplete="off" required={!guide.keys!.secretOptional} />
          </label>
          <button className="btn btn-sm btn-primary" disabled={busy}>Save</button>
        </form>
      )}

      {guide.login && status.saved && !editing && !live && (
        <button type="button" className="btn btn-sm btn-primary" onClick={onLogin} disabled={busy}>Log in to {guide.name}</button>
      )}

      {guide.paste && !live && !editing && (status.saved || !guide.keys) && (
        <form onSubmit={paste} className="flex flex-wrap items-end gap-2" autoComplete="off">
          <label className="min-w-0 flex-1">
            <span className="field">{guide.paste}</span>
            <input className="input w-full" name="value" type="password" autoComplete="off" required />
          </label>
          <button className="btn btn-sm" disabled={busy}>Connect</button>
        </form>
      )}

      {status.saved && !live && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onDisconnect} disabled={busy}>Remove saved keys</button>
      )}
    </section>
  );
}

const empty = (id: BrokerId): BrokerStatus => ({ id, saved: false, masked: "", account: "", loggedInUntil: null, hasSecret: false });

export function BrokerDesk({ initial, redirects, justConnected, loginError }: {
  initial: BrokerStatus[] | null;
  redirects: Record<BrokerId, string>;
  justConnected: BrokerId | null;
  loginError: string | null;
}) {
  const [list, setList] = useState(initial ?? BROKER_IDS.map(empty));
  const [data, setData] = useState<Partial<Record<BrokerId, Loaded>>>({});
  const [error, setError] = useState<string | null>(loginError ?? (initial ? null : "Could not load your saved brokers. Reload the page."));
  const [busy, setBusy] = useState(false);
  const asked = useRef(new Set<BrokerId>());

  const read = useCallback(async (id: BrokerId) => {
    setData((d) => ({ ...d, [id]: { ...d[id], loading: true, error: undefined } }));
    try {
      const result = await loadPortfolio(id);
      if (result.ok) {
        setList(result.data.statuses);
        setData((d) => ({ ...d, [id]: { loading: false, portfolio: result.data.portfolio ?? undefined, at: when.format(new Date()) } }));
      } else {
        setData((d) => ({ ...d, [id]: { ...d[id], loading: false, error: result.error } }));
        // A refused login has ended on the server, so ask again for what is still connected.
        const now = await brokerStatus();
        if (now.ok) setList(now.data);
        if (now.ok && !now.data.find((s) => s.id === id)?.loggedInUntil) setError(result.error);
      }
    } catch {
      setData((d) => ({ ...d, [id]: { ...d[id], loading: false, error: "Could not reach the server. Try again." } }));
    }
  }, []);

  useEffect(() => {
    for (const s of list) {
      if (s.loggedInUntil && !asked.current.has(s.id)) {
        asked.current.add(s.id);
        void read(s.id);
      }
      if (!s.loggedInUntil) asked.current.delete(s.id);
    }
  }, [list, read]);

  async function change(id: BrokerId, action: () => ReturnType<typeof connectBroker>) {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) return setError(result.error);
      asked.current.delete(id);
      setData((d) => ({ ...d, [id]: undefined }));
      setList(result.data);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function login(id: BrokerId) {
    if (GUIDES[id].login === "saved") return change(id, () => connectBroker(id));
    setBusy(true);
    setError(null);
    try {
      const result = await startBrokerLogin(id);
      if (result.ok) window.location.assign(result.data.url);
      else setError(result.error);
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const live = list.filter((s) => s.loggedInUntil);
  return (
    <div className="space-y-5">
      {error && <ErrorNote>{error}</ErrorNote>}
      {justConnected && !error && <Saved>{GUIDES[justConnected].name} connected.</Saved>}
      {live.map((s) => (
        <Account key={s.id} status={s} data={data[s.id]} busy={busy} onRefresh={() => void read(s.id)}
          onDisconnect={() => void change(s.id, () => disconnectBroker(s.id))} />
      ))}
      <h2 className="text-[15px] font-semibold">{live.length ? "Add or manage a broker" : "Connect a broker"}</h2>
      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {list.map((s) => (
          <Connect key={s.id} status={s} redirect={redirects[s.id]} busy={busy}
            onSave={(keys) => void change(s.id, () => saveBrokerKeys(s.id, keys))}
            onLogin={() => void login(s.id)}
            onPaste={(value) => void change(s.id, () => connectBroker(s.id, value))}
            onDisconnect={() => void change(s.id, () => disconnectBroker(s.id))} />
        ))}
      </div>
      <p className="hint max-w-[70ch]">
        Keys and logins are stored encrypted and are never shown again. We never ask for your password, PIN or one time code. You type those only on your broker&apos;s own page. Disconnect removes them from this site.
      </p>
    </div>
  );
}
