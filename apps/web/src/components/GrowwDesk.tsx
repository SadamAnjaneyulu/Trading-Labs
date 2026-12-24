"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { connectGroww, growwStatus, disconnectGroww, resumeGroww } from "@/app/growwActions";
import type { GrowwStatus } from "@/lib/growwTypes";
import { ErrorNote } from "./ui";

const NIFTY = "NSE:NIFTY";
const BANK_NIFTY = "NSE:BANKNIFTY";
const SENSEX = "BSE:SENSEX";
const KEYS = "https://groww.in/trade-api/api-keys";
const POLL_MS = 15_000;
const ist = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium", hour12: false });
const states = {
  running: { label: "Recording", color: "text-gain" },
  scheduled: { label: "Scheduled", color: "text-dim" },
  stopped: { label: "Stopped", color: "text-caution" },
  error: { label: "Recording error", color: "text-loss" },
} as const;

type Operation = "connect" | "disconnect" | "resume" | "refresh";
type RecordingAction = () => ReturnType<typeof growwStatus>;
type Failure = { operation: Operation; text: string };

function RecordingTime({ value, fallback = "None yet" }: { value: string | null; fallback?: string }) {
  return value ? <time dateTime={value}>{ist.format(new Date(value))}</time> : fallback;
}

export function GrowwDesk({ initialStatus, initialError = null, savedKeys = false }: { initialStatus: GrowwStatus | null; initialError?: string | null; savedKeys?: boolean }) {
  const [status, setStatus] = useState(initialStatus);
  const [failure, setFailure] = useState<Failure | null>(initialError ? { operation: "refresh", text: initialError } : null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const initialUnderlying = initialStatus?.connection ? initialStatus.connection.underlying ?? "" : NIFTY;
  const customUnderlying = !["", NIFTY, BANK_NIFTY, SENSEX].includes(initialUnderlying);
  const [underlyingChoice, setUnderlyingChoice] = useState(customUnderlying ? "custom" : initialUnderlying);
  const apiKey = useRef<HTMLInputElement>(null);
  const secret = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const connection = status?.connection;
  const connected = !!connection;
  const canConnect = !!status?.secure && !!status.storage;

  useEffect(() => {
    if (!connected || pending) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const started = version.current;
      try {
        const result = await growwStatus();
        if (disposed || started !== version.current) return;
        if (result.ok) {
          setStatus(result.data);
          setPollError(null);
        } else {
          setPollError(result.error);
        }
      } catch {
        if (!disposed && started === version.current) setPollError("Could not check recording status.");
      }
      if (!disposed && started === version.current) timer = setTimeout(poll, POLL_MS);
    }
    timer = setTimeout(poll, POLL_MS);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [connected, pending]);

  async function run(operation: Operation, action: RecordingAction) {
    version.current += 1;
    setPending(operation);
    setFailure(null);
    setPollError(null);
    try {
      const result = await action();
      if (!result.ok) {
        setFailure({ operation, text: result.error });
        return;
      }
      setStatus(result.data);
    } catch {
      setFailure({ operation, text: "Could not reach the server. Try again." });
    } finally {
      setPending(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !canConnect || !apiKey.current || !secret.current) return;
    const credentials = { apiKey: apiKey.current.value.trim(), secret: secret.current.value.trim() };
    apiKey.current.value = "";
    secret.current.value = "";
    const fields = new FormData(event.currentTarget);
    const depth = String(fields.get("depth") ?? "").trim().toUpperCase() || null;
    const underlying = (underlyingChoice === "custom"
      ? String(fields.get("customUnderlying") ?? "").trim().toUpperCase()
      : underlyingChoice) || null;
    if (!(savedKeys && !credentials.apiKey && !credentials.secret) && (!credentials.apiKey || !credentials.secret)) return setFailure({ operation: "connect", text: "Enter your Groww API key and secret." });
    if (underlyingChoice === "custom" && !underlying) return setFailure({ operation: "connect", text: "Enter the underlying symbol." });
    if (!depth && !underlying) return setFailure({ operation: "connect", text: "Choose at least one market depth instrument or IV underlying." });
    void run("connect", () => connectGroww({ ...credentials, depth, underlying }));
  }

  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className="panel min-w-0 space-y-4" aria-labelledby="groww-status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="groww-status" className="panel-title mb-0">Recording status</h2>
            <span aria-live="polite" className={`chip ${connection ? states[connection.state].color : ""}`}>
              {connection ? states[connection.state].label : status ? "Disconnected" : "Status unavailable"}
            </span>
          </div>
          {connection ? (
            <>
              {connection.message && <p className="text-[15px] text-dim">{connection.message}</p>}
              <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] gap-x-3 gap-y-2.5 text-[15px]">
                <dt className="text-mute">API key</dt><dd className="break-all font-mono">{connection.masked}</dd>
                <dt className="text-mute">Market depth</dt><dd className="break-words">{connection.depth ?? "Off"}</dd>
                <dt className="text-mute">Options IV</dt><dd className="break-words">{connection.underlying ? `${connection.underlying} · CE and PE` : "Off"}</dd>
                <dt className="text-mute">Logged in until</dt><dd><RecordingTime value={connection.loginUntil} fallback="Logs in at the next sample" /></dd>
                <dt className="text-mute">Last sample</dt><dd><RecordingTime value={connection.lastSample} /></dd>
                <dt className="text-mute">Last successful storage upload</dt><dd><RecordingTime value={connection.lastArchive} /></dd>
                <dt className="text-mute">Next scheduled sample</dt><dd><RecordingTime value={connection.next} fallback="Unscheduled" /></dd>
                <dt className="text-mute">Samples pending upload</dt><dd className="num">{connection.pending}</dd>
              </dl>
              <p className="hint">Times are in IST.</p>
            </>
          ) : (
            <p className="text-[15px] text-dim">{status ? "Connect to start collecting the feeds you select." : "Refresh to check the server and storage connection."}</p>
          )}
          {failure && failure.operation !== "connect" && <ErrorNote>{failure.text}</ErrorNote>}
          {pollError && <ErrorNote>{pollError}</ErrorNote>}
          <div className="flex flex-wrap gap-2">
            {connection && (connection.state === "error" || (connection.state === "stopped" && connection.pending > 0)) && (
              <button type="button" className="btn" disabled={!!pending || !canConnect} onClick={() => void run("resume", resumeGroww)}>
                {pending === "resume" ? "Resuming" : "Resume recording"}
              </button>
            )}
            <button type="button" className="btn" disabled={!!pending} onClick={() => void run("refresh", growwStatus)}>
              {pending === "refresh" ? "Refreshing" : "Refresh status"}
            </button>
            {connection && connection.state !== "stopped" && (
              <button type="button" className="btn-danger" disabled={!!pending} onClick={() => void run("disconnect", disconnectGroww)}>
                {pending === "disconnect" ? "Disconnecting" : "Disconnect"}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <Link href="/app/markets/past?show=book&live=1" className="btn-ghost btn-sm">Depth chart</Link>
            <Link href="/app/markets/past?show=iv&live=1" className="btn-ghost btn-sm">IV chart</Link>
            <Link href="/app/markets/past?show=book" className="btn-ghost btn-sm">Replay depth archive</Link>
            <Link href="/app/markets/past?show=iv" className="btn-ghost btn-sm">Replay IV archive</Link>
          </div>
        </section>

        <section className="panel min-w-0 space-y-4" aria-labelledby="groww-connect">
          <div>
            <h2 id="groww-connect" className="panel-title">{connection ? "Update connection" : "Connect Groww"}</h2>
            <p className="text-[15px] text-dim">Enter the API key and secret from <a className="underline" href={KEYS} target="_blank" rel="noopener noreferrer">Groww’s API keys page</a>. You enter them once.</p>
            <p className="hint mt-2">Groww ends every login at 06:00 IST, so approve the key on that page each trading day. The desk only reads market data and never places orders.</p>
          </div>
          {status && !status.storage && <ErrorNote>Hugging Face storage needs to be configured before recording can start.</ErrorNote>}
          {status && !status.secure && <ErrorNote>Server credential encryption needs to be configured before Groww can connect.</ErrorNote>}
          <form aria-label="Groww connection" onSubmit={submit} autoComplete="off">
            <fieldset className="space-y-3 disabled:opacity-60" disabled={!!pending || !canConnect}>
              {savedKeys && <p className="hint">Your Groww keys are saved on the Brokers page. Leave both boxes empty to use them.</p>}
              <label className="field">
                Groww API key
                <input ref={apiKey} className="input" type="password" autoComplete="off" required={!savedKeys} />
              </label>
              <label className="field">
                Groww API secret
                <input ref={secret} className="input" type="password" autoComplete="new-password" required={!savedKeys} />
              </label>
              <label className="field">
                Market depth instrument (optional)
                <input className="input font-mono" name="depth" placeholder="NSE:RELIANCE" defaultValue={initialStatus?.connection?.depth ?? ""} />
              </label>
              <label className="field">
                Options IV underlying
                <select className="input" value={underlyingChoice} onChange={(event) => setUnderlyingChoice(event.target.value)}>
                  <option value={NIFTY}>NIFTY</option>
                  <option value={BANK_NIFTY}>BANKNIFTY</option>
                  <option value={SENSEX}>SENSEX</option>
                  <option value="custom">Another underlying</option>
                  <option value="">Off</option>
                </select>
              </label>
              {underlyingChoice === "custom" && (
                <label className="field">
                  Underlying symbol
                  <input className="input font-mono" name="customUnderlying" placeholder="NSE:RELIANCE" defaultValue={customUnderlying ? initialUnderlying : ""} required />
                </label>
              )}
              <p className="hint">Depth is five levels each side for one stock, future or option, such as NSE:RELIANCE or NSE:NIFTY26DECFUT. An index has no order book. IV records calls (CE) and puts (PE).</p>
              {failure?.operation === "connect" && <ErrorNote>{failure.text}</ErrorNote>}
              <button type="submit" className="btn-primary">
                {pending === "connect" ? "Connecting" : connection ? "Reconnect Groww" : "Connect Groww"}
              </button>
            </fieldset>
          </form>
        </section>
      </div>
      <section className="panel" aria-labelledby="groww-schedule">
        <h2 id="groww-schedule" className="panel-title">Recording schedule</h2>
        <p className="max-w-[78ch] text-[15px] leading-relaxed text-dim">
          The server queue targets a sample every 15 seconds on weekdays from 09:15 to 15:30 IST while the key is approved for the day. If Groww refuses the login, it tries again every 10 minutes, or straight away when you press Resume recording.
          Exchange holidays follow the weekday schedule. Queue and storage usage may incur charges.
          Disconnect here to stop the recorder, or revoke the key in Groww.
        </p>
      </section>
    </div>
  );
}
