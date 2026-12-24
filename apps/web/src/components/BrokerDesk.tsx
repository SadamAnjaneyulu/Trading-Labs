"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { connectBroker, disconnectBroker, saveBrokerKeys, startBrokerLogin } from "@/app/brokerActions";
import { BROKER_IDS, BROKER_NAMES, type BrokerId, type BrokerStatus } from "@/lib/brokers/types";
import { ErrorNote, Saved } from "./ui";

type Guide = {
  /** What the user still has to do to stay connected, shown on the card. */
  effort: string;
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
    effort: "One click a day. Exchange rules require you to log in yourself.",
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
    effort: "One click a day. Upstox ends every login overnight.",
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
    effort: "Paste a token once. The site renews it for you.",
    steps: [
      "On Dhan Web, open your profile and create an access token.",
      "Paste it here once. The site renews it twice a day, and asks for a new one only if Dhan refuses.",
      "Renewing ends the pasted token, so give this site a token you do not use anywhere else.",
      "Current prices need Dhan's paid Data API plan. Without it you see quantity and cost.",
    ],
    link: { href: "https://web.dhan.co", label: "Dhan Web" },
    paste: "Access token",
  },
  groww: {
    effort: "Nothing daily with a TOTP token. One approval a day with an API key and secret.",
    steps: [
      "On Groww's API keys page choose Generate TOTP token (under Generate API key). It needs Groww's trading API plan.",
      "Copy the TOTP token and the secret shown with it, and save both here. The site then logs in by itself.",
      "Groww's guides disagree on whether a TOTP token also needs a daily approval. If it does, this card will say so.",
      "An API key and secret work too, but Groww asks you to approve that key every day.",
    ],
    link: { href: "https://groww.in/trade-api/api-keys", label: "Groww API keys" },
    keys: { key: "API key", secret: "API secret" },
    login: "saved",
  },
  icici: {
    effort: "One click a day. ICICI ends every login at midnight.",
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

const when = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Saving = { key: string; secret: string; totp?: boolean };

/** The one line a user reads first: is it on, and does it need them. */
function state(status: BrokerStatus) {
  if (status.loggedInUntil) return { label: status.renews ? "Connected · renews itself" : "Connected", tone: "text-gain" };
  if (!status.saved) return { label: "Not connected", tone: "" };
  return { label: status.problem ? "Needs attention" : "Log in needed", tone: "text-caution" };
}

function Connect({ status, redirect, busy, onSave, onLogin, onPaste, onDisconnect }: {
  status: BrokerStatus; redirect: string; busy: boolean;
  onSave: (keys: Saving) => void;
  onLogin: () => void;
  onPaste: (value: string) => void;
  onDisconnect: () => void;
}) {
  const guide = GUIDES[status.id];
  const name = BROKER_NAMES[status.id];
  const [editing, setEditing] = useState(false);
  const [totp, setTotp] = useState(status.id === "groww");
  const live = !!status.loggedInUntil;
  const showKeys = !!guide.keys && (!status.saved || editing);
  const chip = state(status);
  const labels = totp ? { key: "TOTP token", secret: "TOTP secret" } : guide.keys;

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    onSave({ key: String(fields.get("key") ?? "").trim(), secret: String(fields.get("secret") ?? "").trim(), ...(totp ? { totp } : {}) });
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
    <section className="panel min-w-0 space-y-3" aria-label={`Connect ${name}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="panel-title mb-0">{name}</h3>
        <span className={`chip ${chip.tone}`}>{chip.label}</span>
      </div>
      <p className="text-[14.5px] text-dim">{guide.effort}</p>
      {live && (
        <p className="text-[14.5px]">
          {status.account && <span className="font-medium">{status.account}. </span>}
          {status.renews ? "Stays connected. Current login runs to " : "Logged in until "}{when.format(new Date(status.loggedInUntil!))} IST.
        </p>
      )}
      {status.problem && <p role="alert" className="text-[14.5px] text-caution">{status.problem}</p>}
      {status.checkedAt && <p className="hint">Last confirmed with {name}: {when.format(new Date(status.checkedAt))} IST</p>}
      <details>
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
          Key {status.masked} saved{guide.keys.secretOptional && !status.hasSecret ? " without the secret key" : ""}.{" "}
          <button type="button" className="underline" onClick={() => setEditing(true)}>Change</button>
        </p>
      )}
      {showKeys && (
        <form onSubmit={save} className="space-y-2" autoComplete="off">
          {status.id === "groww" && (
            <label className="block">
              <span className="field">Login type</span>
              <select className="input w-full" value={totp ? "totp" : "key"} onChange={(e) => setTotp(e.target.value === "totp")}>
                <option value="totp">TOTP token (no daily step)</option>
                <option value="key">API key and secret (approve daily)</option>
              </select>
            </label>
          )}
          <label className="block">
            <span className="field">{labels!.key}</span>
            <input className="input w-full" name="key" type="password" autoComplete="off" required />
          </label>
          <label className="block">
            <span className="field">{labels!.secret}{guide.keys!.secretOptional ? " (optional)" : ""}</span>
            <input className="input w-full" name="secret" type="password" autoComplete="off" required={!guide.keys!.secretOptional} />
          </label>
          <button className="btn btn-sm btn-primary" disabled={busy}>{guide.login === "redirect" ? "Save and log in" : "Save and connect"}</button>
        </form>
      )}

      {guide.login && status.saved && !editing && !live && (
        <button type="button" className="btn btn-sm btn-primary" onClick={onLogin} disabled={busy}>Log in to {name}</button>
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

      {live && (
        <div className="flex flex-wrap gap-2">
          {status.id === "icici" && <Link className="btn btn-sm" href="/app/markets">Open Markets</Link>}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onDisconnect} disabled={busy}>Disconnect</button>
        </div>
      )}
      {status.saved && !live && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onDisconnect} disabled={busy}>Remove saved keys</button>
      )}
    </section>
  );
}

const PROMISES = [
  ["Read only", "No code on this site can place, change or cancel an order."],
  ["Encrypted", "Keys and logins are stored with AES-256-GCM, tied to your account, and never shown again."],
  ["Your password stays with your broker", "We never ask for your broker password or PIN. You type those only on your broker's own page."],
  ["Off when you say", "Disconnect deletes the saved keys and login from this site and stops any renewal."],
];

const empty = (id: BrokerId): BrokerStatus => ({ id, saved: false, masked: "", account: "", loggedInUntil: null, hasSecret: false });

export function BrokerDesk({ initial, redirects, justConnected, loginError }: {
  initial: BrokerStatus[] | null;
  redirects: Record<BrokerId, string>;
  justConnected: BrokerId | null;
  loginError: string | null;
}) {
  const [list, setList] = useState(initial ?? BROKER_IDS.map(empty));
  const [error, setError] = useState<string | null>(loginError ?? (initial ? null : "Could not load your saved brokers. Reload the page."));
  const [busy, setBusy] = useState(false);

  async function change(action: () => ReturnType<typeof connectBroker>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      setList(result.data);
      return true;
    } catch {
      setError("Could not reach the server. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function login(id: BrokerId) {
    if (GUIDES[id].login === "saved") return change(() => connectBroker(id));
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

  const live = list.some((s) => s.loggedInUntil);
  const waiting = list.filter((s) => s.saved && !s.loggedInUntil && GUIDES[s.id].login);
  return (
    <div className="space-y-5">
      {error && <ErrorNote>{error}</ErrorNote>}
      {justConnected && !error && (
        <p className="flex flex-wrap items-center gap-3">
          <Saved>{BROKER_NAMES[justConnected]} connected.</Saved>
          <Link className="btn btn-sm" href="/app/portfolio">Open Portfolio</Link>
        </p>
      )}
      {waiting.length > 0 && (
        <section className="panel flex flex-wrap items-center gap-3" aria-label="Logins needed">
          <p className="mr-auto text-[14.5px]">
            {waiting.length === 1 ? "One broker is waiting for today's login." : `${waiting.length} brokers are waiting for today's login.`}
          </p>
          {waiting.map((s) => (
            <button key={s.id} type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => void login(s.id)}>
              Reconnect {BROKER_NAMES[s.id]}
            </button>
          ))}
        </section>
      )}
      <h2 className="text-[15px] font-semibold">{live ? "Add or manage a broker" : "Connect a broker"}</h2>
      <div className="grid items-start gap-5 md:grid-cols-2 xl:grid-cols-3">
        {list.map((s) => (
          <Connect key={s.id} status={s} redirect={redirects[s.id]} busy={busy}
            onSave={(keys) => void change(() => saveBrokerKeys(s.id, keys)).then((saved) => {
              if (saved && GUIDES[s.id].login === "redirect") void login(s.id);
            })}
            onLogin={() => void login(s.id)}
            onPaste={(value) => void change(() => connectBroker(s.id, value))}
            onDisconnect={() => void change(() => disconnectBroker(s.id))} />
        ))}
      </div>
      <section className="panel" aria-label="How your connection is protected">
        <h2 className="panel-title">How your connection is protected</h2>
        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {PROMISES.map(([title, detail]) => (
            <div key={title}>
              <dt className="text-[14.5px] font-semibold">{title}</dt>
              <dd className="text-[14.5px] text-dim">{detail}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
