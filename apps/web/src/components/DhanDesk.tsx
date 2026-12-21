"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { connectDhan, dhanStatus, disconnectDhan, resumeDhan } from "@/app/dhanActions";
import type { DhanStatus } from "@/lib/dhanTypes";
import { ErrorNote } from "./ui";

const NIFTY = "IDX_I:13";
const BANK_NIFTY = "IDX_I:25";
const POLL_MS = 15_000;
const ist = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "medium", hour12: false });
const states = {
  running: { label: "Recording", color: "text-gain" },
  scheduled: { label: "Scheduled", color: "text-dim" },
  stopped: { label: "Stopped", color: "text-caution" },
  error: { label: "Recording error", color: "text-loss" },
} as const;

type Operation = "connect" | "disconnect" | "resume" | "refresh";
type RecordingAction = () => ReturnType<typeof dhanStatus>;
type Failure = { operation: Operation; text: string };

function RecordingTime({ value, fallback = "None yet" }: { value: string | null; fallback?: string }) {
  return value ? <time dateTime={value}>{ist.format(new Date(value))}</time> : fallback;
}

export function DhanDesk({ initialStatus, initialError = null }: { initialStatus: DhanStatus | null; initialError?: string | null }) {
  const [status, setStatus] = useState(initialStatus);
  const [failure, setFailure] = useState<Failure | null>(initialError ? { operation: "refresh", text: initialError } : null);
  const [pollError, setPollError] = useState<string | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const initialUnderlying = initialStatus?.connection ? initialStatus.connection.underlying ?? "" : NIFTY;
  const customUnderlying = !["", NIFTY, BANK_NIFTY].includes(initialUnderlying);
  const [underlyingChoice, setUnderlyingChoice] = useState(customUnderlying ? "custom" : initialUnderlying);
  const clientId = useRef<HTMLInputElement>(null);
  const token = useRef<HTMLInputElement>(null);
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
        const result = await dhanStatus();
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
      if (operation === "connect" && clientId.current) clientId.current.value = "";
    } catch {
      setFailure({ operation, text: "Could not reach the server. Try again." });
    } finally {
      setPending(null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !canConnect || !token.current) return;
    const secret = token.current.value.trim();
    token.current.value = "";
    const id = clientId.current?.value.trim() ?? "";
    const fields = new FormData(event.currentTarget);
    const depth = String(fields.get("depth") ?? "").trim().toUpperCase() || null;
    const underlying = (underlyingChoice === "custom"
      ? String(fields.get("customUnderlying") ?? "").trim().toUpperCase()
      : underlyingChoice) || null;
    if (!id || !secret) return setFailure({ operation: "connect", text: "Enter your Dhan client ID and access token." });
    if (underlyingChoice === "custom" && !underlying) return setFailure({ operation: "connect", text: "Enter a custom Dhan IV underlying." });
    if (!depth && !underlying) return setFailure({ operation: "connect", text: "Choose at least one market depth instrument or IV underlying." });
    void run("connect", () => connectDhan({ clientId: id, token: secret, depth, underlying }));
  }

  return (
    <div className="space-y-5">
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <section className="panel min-w-0 space-y-4" aria-labelledby="dhan-status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="dhan-status" className="panel-title mb-0">Recording status</h2>
            <span aria-live="polite" className={`chip ${connection ? states[connection.state].color : ""}`}>
              {connection ? states[connection.state].label : status ? "Disconnected" : "Status unavailable"}
            </span>
          </div>
          {connection ? (
            <>
              {connection.message && <p className="text-[14px] text-dim">{connection.message}</p>}
              <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] gap-x-3 gap-y-2.5 text-[14px]">
                <dt className="text-mute">Client ID</dt><dd className="break-all font-mono">{connection.masked}</dd>
                <dt className="text-mute">Market depth</dt><dd className="break-words">{connection.depth ?? "Off"}</dd>
                <dt className="text-mute">Options IV</dt><dd className="break-words">{connection.underlying ? `${connection.underlying} · CE and PE` : "Off"}</dd>
                <dt className="text-mute">Token expires</dt><dd><RecordingTime value={connection.expiresAt} /></dd>
                <dt className="text-mute">Last sample</dt><dd><RecordingTime value={connection.lastSample} /></dd>
                <dt className="text-mute">Last successful storage upload</dt><dd><RecordingTime value={connection.lastArchive} /></dd>
                <dt className="text-mute">Next scheduled sample</dt><dd><RecordingTime value={connection.next} fallback="Unscheduled" /></dd>
                <dt className="text-mute">Samples pending upload</dt><dd className="num">{connection.pending}</dd>
              </dl>
              <p className="hint">Times are in IST.</p>
            </>
          ) : (
            <p className="text-[14px] text-dim">{status ? "Connect to start collecting the feeds you select." : "Refresh to check the server and storage connection."}</p>
          )}
          {failure && failure.operation !== "connect" && <ErrorNote>{failure.text}</ErrorNote>}
          {pollError && <ErrorNote>{pollError}</ErrorNote>}
          <div className="flex flex-wrap gap-2">
            {connection && (connection.state === "error" || (connection.state === "stopped" && connection.pending > 0)) && (
              <button type="button" className="btn" disabled={!!pending || !canConnect} onClick={() => void run("resume", resumeDhan)}>
                {pending === "resume" ? "Resuming" : "Resume recording"}
              </button>
            )}
            <button type="button" className="btn" disabled={!!pending} onClick={() => void run("refresh", dhanStatus)}>
              {pending === "refresh" ? "Refreshing" : "Refresh status"}
            </button>
            {connection && connection.state !== "stopped" && (
              <button type="button" className="btn-danger" disabled={!!pending} onClick={() => void run("disconnect", disconnectDhan)}>
                {pending === "disconnect" ? "Disconnecting" : "Disconnect"}
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2 border-t border-line pt-3">
            <Link href="/app/charts?kind=depth" className="btn-ghost btn-sm">Depth chart</Link>
            <Link href="/app/charts?kind=iv" className="btn-ghost btn-sm">IV chart</Link>
            <Link href="/app/charts?kind=depth&history=1" className="btn-ghost btn-sm">Replay depth archive</Link>
            <Link href="/app/charts?kind=iv&history=1" className="btn-ghost btn-sm">Replay IV archive</Link>
          </div>
        </section>

        <section className="panel min-w-0 space-y-4" aria-labelledby="dhan-connect">
          <div>
            <h2 id="dhan-connect" className="panel-title">{connection ? "Update connection" : "Connect Dhan"}</h2>
            <p className="text-[14px] text-dim">With an active Data API plan, open <a className="underline" href="https://web.dhan.co" target="_blank" rel="noopener noreferrer">Dhan Web</a> → Profile → Trading &amp; Data APIs → Generate Access Token / API Key. Enter the 24-hour access token here.</p>
            <p className="hint mt-2">The desk only reads market data. Reconnect with a fresh token when it expires.</p>
          </div>
          {status && !status.storage && <ErrorNote>Hugging Face storage needs to be configured before recording can start.</ErrorNote>}
          {status && !status.secure && <ErrorNote>Server credential encryption needs to be configured before Dhan can connect.</ErrorNote>}
          <form aria-label="Dhan connection" onSubmit={submit} autoComplete="off">
            <fieldset className="space-y-3 disabled:opacity-60" disabled={!!pending || !canConnect}>
              <label className="field">
                Dhan client ID
                <input ref={clientId} className="input" autoComplete="off" required />
              </label>
              <label className="field">
                Dhan access token
                <input ref={token} className="input" type="password" autoComplete="new-password" required />
              </label>
              <label className="field">
                Market depth instrument (optional)
                <input className="input font-mono" name="depth" placeholder="NSE_EQ:14366" defaultValue={initialStatus?.connection?.depth ?? ""} />
              </label>
              <label className="field">
                Options IV underlying
                <select className="input" value={underlyingChoice} onChange={(event) => setUnderlyingChoice(event.target.value)}>
                  <option value={NIFTY}>NIFTY</option>
                  <option value={BANK_NIFTY}>BANKNIFTY</option>
                  <option value="custom">Custom Dhan underlying</option>
                  <option value="">Off</option>
                </select>
              </label>
              {underlyingChoice === "custom" && (
                <label className="field">
                  Custom underlying ID
                  <input className="input font-mono" name="customUnderlying" placeholder="IDX_I:13" defaultValue={customUnderlying ? initialUnderlying : ""} required />
                </label>
              )}
              <p className="hint">IV records calls (CE) and puts (PE). Use Dhan’s segment and security ID for custom instruments.</p>
              {failure?.operation === "connect" && <ErrorNote>{failure.text}</ErrorNote>}
              <button type="submit" className="btn-primary">
                {pending === "connect" ? "Connecting" : connection ? "Reconnect Dhan" : "Connect Dhan"}
              </button>
            </fieldset>
          </form>
        </section>
      </div>
      <section className="panel" aria-labelledby="dhan-schedule">
        <h2 id="dhan-schedule" className="panel-title">Recording schedule</h2>
        <p className="max-w-[78ch] text-[14px] leading-relaxed text-dim">
          The server queue targets a sample every 15 seconds on weekdays from 09:15 to 15:30 IST until the token expires.
          Exchange holidays follow the weekday schedule. Queue and storage usage may incur charges.
          Disconnect here to stop the recorder, or revoke the access token in Dhan.
        </p>
      </section>
    </div>
  );
}
