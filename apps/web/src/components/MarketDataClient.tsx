"use client";

import { baseCostFor } from "@/lib/baseCosts";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deleteInstrument, marketBars, marketIngest, marketIngestUpload, marketUploadUrl, saveInstrument, type InstrumentInput } from "@/app/actions";
import type { BarsResult, LakeSeries } from "@/lib/engine";
import { useOutput } from "./Output";
import { ErrorNote, Saved } from "./ui";

const TF = ["1s", "5s", "1m", "3m", "5m", "15m", "30m", "1h", "4h", "1d"];
const ASSET = ["Index future", "Commodity future", "Equity", "Index option", "Stock option", "Crypto", "FX", "Other"] as const;

type Instrument = { id: string; market: string; symbol: string; name: string; assetClass: string; exchange: string; currency: string; timezone: string; sessionCutover: string | null; tickSize: number | null; pointValue: number | null; lotSize: number | null; notes: string;
  costPerContract: number | null; slippagePoints: number | null; contracts: number | null; capital: number | null; intrabar: string | null; costSource: string };

export function MarketDataClient({ coverage, coverageError, instruments, isAdmin, directUpload }: { coverage: LakeSeries[]; coverageError: string | null; instruments: Instrument[]; isAdmin: boolean; directUpload: boolean }) {
  const router = useRouter();
  const { log } = useOutput();
  const [pending, start] = useTransition();

  const [q, setQ] = useState({ market: coverage[0]?.market ?? "", symbol: coverage[0]?.symbol ?? "", timeframe: coverage[0]?.timeframe ?? "1m", start: "", end: "", resample: "" });
  const [bars, setBars] = useState<BarsResult | null>(null);
  const [qErr, setQErr] = useState<string | null>(null);

  const [ing, setIng] = useState({ market: "", symbol: "", timeframe: "1m", tz: "Asia/Kolkata", cutover: "" });
  const [file, setFile] = useState<File | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [iErr, setIErr] = useState<string | null>(null);
  const [iMsg, setIMsg] = useState<string | null>(null);

  const blankInst = { market: "", symbol: "", name: "", assetClass: "Index future", exchange: "", currency: "USD", timezone: "America/Chicago", sessionCutover: "", tickSize: "", pointValue: "", lotSize: "", notes: "", costPerContract: "", slippagePoints: "", contracts: "", capital: "", intrabar: "", costSource: "" };
  const [inst, setInst] = useState<Record<string, string>>(blankInst);
  const [nErr, setNErr] = useState<string | null>(null);
  const [nMsg, setNMsg] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);

  return (
    <div className="space-y-5">
      <section className="panel">
        <h2 className="panel-title">Stored series</h2>
        {coverageError ? (
          <ErrorNote>{coverageError}</ErrorNote>
        ) : coverage.length === 0 ? (
          <p className="leading-relaxed text-dim">
            No market data stored yet. {isAdmin ? "Add bars from a CSV file in the section below." : "Market data is added by the lab's administrator and shared with every account."}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Symbol</th>
                  <th>Timeframe</th>
                  <th className="text-right">Bars</th>
                  <th className="text-right">Sessions</th>
                  <th>First bar (UTC)</th>
                  <th>Last bar (UTC)</th>
                  <th className="text-right">Stored</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {coverage.map((c) => (
                  <tr key={`${c.market}/${c.symbol}/${c.timeframe}`}>
                    <td>{c.market}</td>
                    <td className="font-medium">{c.symbol}</td>
                    <td>{c.timeframe}</td>
                    <td className="num">{c.rows.toLocaleString("en-US")}</td>
                    <td className="num">{c.sessions.toLocaleString("en-US")}</td>
                    <td className="text-dim">{c.first.slice(0, 16)}</td>
                    <td className="text-dim">{c.last.slice(0, 16)}</td>
                    <td className="num">{c.bytes != null ? `${(c.bytes / 1_000_000).toFixed(1)} MB` : ""}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => {
                          setQ({ ...q, market: c.market, symbol: c.symbol, timeframe: c.timeframe });
                          document.getElementById("bars")?.scrollIntoView({ behavior: "smooth", block: "start" });
                        }}
                      >
                        Use below
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {coverage.some((c) => c.bytes != null) && (
              <p className="hint mt-2">
                {(coverage.reduce((a, c) => a + (c.bytes ?? 0), 0) / 1_000_000_000).toFixed(2)} GB stored in total. Free bucket plans
                include 10 GB.
              </p>
            )}
          </div>
        )}
      </section>

      <section id="bars" className="panel scroll-mt-6 space-y-4">
        <h2 className="panel-title">Look at bars</h2>
        <p className="hint">
          Crypto needs no loading: use market <span className="num">binance</span> (spot) or <span className="num">binance-perp</span>, a pair such as{" "}
          <span className="num">BTCUSDT</span> and a From date. The live order book is on the <Link className="underline" href="/app/crypto">Crypto order book</Link> page.
        </p>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <label className="field">Market<input className="input" value={q.market} onChange={(e) => setQ({ ...q, market: e.target.value })} /></label>
          <label className="field">Symbol<input className="input" value={q.symbol} onChange={(e) => setQ({ ...q, symbol: e.target.value })} /></label>
          <label className="field">
            Stored timeframe
            <select className="input" value={q.timeframe} onChange={(e) => setQ({ ...q, timeframe: e.target.value })}>
              {TF.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label className="field">From (UTC)<input className="input" type="date" value={q.start} onChange={(e) => setQ({ ...q, start: e.target.value })} /></label>
          <label className="field">Before (UTC)<input className="input" type="date" value={q.end} onChange={(e) => setQ({ ...q, end: e.target.value })} /></label>
          <label className="field">Resample to minutes<input className="input num" inputMode="numeric" placeholder="optional" value={q.resample} onChange={(e) => setQ({ ...q, resample: e.target.value })} /></label>
        </div>
        <button
          className="btn-primary"
          type="button"
          disabled={pending || !q.market || !q.symbol}
          onClick={() =>
            start(async () => {
              setQErr(null);
              const r = await marketBars({ market: q.market, symbol: q.symbol, timeframe: q.timeframe, start: q.start || undefined, end: q.end || undefined, resample_minutes: q.resample ? Number(q.resample) : null });
              if (!r.ok) return setQErr(r.error);
              setBars(r.data);
              log(`Bars ${q.market}/${q.symbol}/${q.timeframe}${q.resample ? ` resampled to ${q.resample}m` : ""}: ${r.data.rows} rows${r.data.truncated ? " (more stored; narrow the dates)" : ""}`);
            })
          }
        >
          Show bars
        </button>
        {qErr && <ErrorNote>{qErr}</ErrorNote>}
        {bars && bars.rows === 0 && (
          <p className="text-[14px] text-dim">
            No {q.timeframe} bars stored for {q.market}/{q.symbol}
            {q.start || q.end ? " in this date range" : ""}. Check the market, symbol and timeframe against Stored series above.
          </p>
        )}
        {bars && bars.rows > 500 && (
          <p className="hint">
            Showing the first 500 of {bars.rows.toLocaleString()} bars{bars.truncated ? ", and more are stored" : ""}. Narrow the dates or resample to see the rest.
          </p>
        )}
        {bars && bars.rows > 0 && (
          <div className="table-scroll max-h-96 overflow-auto rounded-[8px] border border-line">
            <table className="table">
              <thead>
                <tr>
                  {[["ts", "Time (UTC)"], ["session_date", "Session"], ["open", "Open"], ["high", "High"], ["low", "Low"], ["close", "Close"], ["volume", "Volume"], ["open_interest", "Open interest"]].map(([h, label]) => (
                    <th key={h} className={h === "ts" || h === "session_date" ? "" : "text-right"}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: Math.min(bars.rows, 500) }, (_, i) => (
                  <tr key={i}>
                    <td className="text-dim">{String(bars.columns.ts[i]).slice(0, 19)}</td>
                    <td className="text-dim">{String(bars.columns.session_date[i])}</td>
                    {["open", "high", "low", "close", "volume", "open_interest"].map((c) => (
                      <td key={c} className="num">{bars.columns[c]?.[i] ?? ""}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">Resampling groups bars inside each trading session, starting at the session&apos;s first bar, so no bar spans two sessions.</p>
      </section>

      {isAdmin && (
        <section className="panel space-y-4">
          <div>
          <h2 className="panel-title mb-1">Add bars from a CSV</h2>
          <p className="text-[14px] text-dim">
            Columns: datetime, open, high, low, close, volume and optionally open_interest, in the exchange&apos;s local time, or with a UTC
            offset such as 2025-01-02 09:15:00+05:30. Rows are merged into the lake; a bar sent again replaces the old one.
            {directUpload ? " Files up to 200 MB go straight to storage, so this works from a phone too." : " Up to 20 MB here; use the command line for bigger files."}
          </p>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <label className="field">Market<input className="input" placeholder="nse, cme" value={ing.market} onChange={(e) => setIng({ ...ing, market: e.target.value })} /></label>
            <label className="field">Symbol<input className="input" placeholder="NIFTYFUT, MNQ" value={ing.symbol} onChange={(e) => setIng({ ...ing, symbol: e.target.value })} /></label>
            <label className="field">
              Timeframe
              <select className="input" value={ing.timeframe} onChange={(e) => setIng({ ...ing, timeframe: e.target.value })}>
                {TF.map((t) => <option key={t}>{t}</option>)}
              </select>
            </label>
            <label className="field">Time zone of the CSV<input className="input" value={ing.tz} onChange={(e) => setIng({ ...ing, tz: e.target.value })} /></label>
            <label className="field">Session starts the evening before at<input className="input" placeholder="17:00 for CME, empty for NSE" value={ing.cutover} onChange={(e) => setIng({ ...ing, cutover: e.target.value })} /></label>
          </div>
          <label className="field">
            CSV file
            <input className="input" type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </label>
          <button
            className="btn-primary"
            type="button"
            disabled={pending || !file || !ing.market || !ing.symbol}
            onClick={() =>
              start(async () => {
                if (!file) return;
                setIErr(null);
                setIMsg(null);
                const meta = { market: ing.market, symbol: ing.symbol, timeframe: ing.timeframe, tz: ing.tz, session_cutover: ing.cutover || undefined };
                let r;
                if (directUpload) {
                  setStep("Getting an upload link");
                  const u = await marketUploadUrl({ bytes: file.size });
                  if (!u.ok) { setStep(null); return setIErr(u.error); }
                  setStep(`Uploading ${(file.size / 1_000_000).toFixed(1)} MB`);
                  const put = await fetch(u.data.url, { method: "PUT", body: file, headers: { "content-type": u.data.contentType } }).catch(() => null);
                  if (!put || !put.ok) {
                    setStep(null);
                    return setIErr(put ? `Upload to storage failed (${put.status}). Check the bucket's CORS rule for this site.` : "Upload to storage failed. Check your connection and the bucket's CORS rule.");
                  }
                  setStep("Checking and merging the bars");
                  r = await marketIngestUpload({ key: u.data.key, ...meta });
                } else {
                  if (file.size > 20_000_000) return setIErr("Files over 20 MB need bucket storage or the command line.");
                  setStep("Checking and merging the bars");
                  r = await marketIngest({ ...meta, csv: await file.text() });
                }
                setStep(null);
                if (!r.ok) return setIErr(r.error);
                const years = Object.entries(r.data.rows_by_year).map(([y, n]) => `${y}: ${n}`).join(", ");
                setIMsg(`Merged ${r.data.rows_in} rows. Rows now stored by year: ${years}`);
                log(`Ingested ${r.data.rows_in} bars into ${ing.market}/${ing.symbol}/${ing.timeframe}`);
                router.refresh();
              })
            }
          >
            {step ?? "Add to the lake"}
          </button>
          {iMsg && <Saved>{iMsg}</Saved>}
          {iErr && <ErrorNote>{iErr}</ErrorNote>}
          {!directUpload && (
            <pre className="hint overflow-x-auto whitespace-pre rounded-[8px] border border-line bg-desk p-3 font-mono">{`cd services/engine
LAKE_ROOT=/path/to/lake python -m engine.lake ingest-bars data.csv \\
  --market cme --symbol MNQ --timeframe 1m --tz America/Chicago --session-cutover 17:00`}</pre>
          )}
        </section>
      )}

      <section className="panel space-y-4">
        <div>
          <h2 className="panel-title mb-1">Instruments</h2>
          <p className="text-[14px] text-dim">Contract details the lab uses to turn points into money and dates into sessions. Market and symbol match the lake.</p>
        </div>
        {instruments.length > 0 && (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Symbol</th><th>Market</th><th>Class</th><th>Exchange</th><th>Currency</th><th>Time zone</th><th>Session from</th>
                  <th className="text-right">Tick</th><th className="text-right">Point value</th><th className="text-right">Lot</th><th />
                </tr>
              </thead>
              <tbody>
                {instruments.map((i) => (
                  <tr key={i.id}>
                    <td className="font-medium">{i.symbol}</td><td>{i.market}</td><td>{i.assetClass}</td><td>{i.exchange}</td><td>{i.currency}</td>
                    <td>{i.timezone}</td><td>{i.sessionCutover ?? "same day"}</td>
                    <td className="num">{i.tickSize ?? ""}</td><td className="num">{i.pointValue ?? ""}</td><td className="num">{i.lotSize ?? ""}</td>
                    <td className="text-right">
                      {removeId === i.id ? (
                        <span className="inline-flex gap-1">
                          <button
                            className="btn-danger btn-sm"
                            type="button"
                            disabled={pending}
                            aria-label={`Confirm removing ${i.symbol}`}
                            onClick={() =>
                              start(async () => {
                                setNErr(null);
                                const r = await deleteInstrument(i.id);
                                setRemoveId(null);
                                if (!r.ok) return setNErr(r.error);
                                log(`Instrument removed: ${i.market}/${i.symbol}`);
                                setNMsg(`${i.symbol} removed`);
                                if (inst.id === i.id) setInst(blankInst);
                                router.refresh();
                              })
                            }
                          >
                            Remove
                          </button>
                          <button className="btn-ghost btn-sm" type="button" onClick={() => setRemoveId(null)}>
                            Keep
                          </button>
                        </span>
                      ) : (
                        <span className="inline-flex gap-1">
                          <button
                            className="btn-ghost btn-sm"
                            type="button"
                            aria-label={`Edit ${i.symbol}`}
                            onClick={() => {
                              setNMsg(null);
                              setInst(Object.fromEntries(Object.entries(i).map(([k, v]) => [k, v == null ? "" : String(v)])));
                              document.getElementById("instrument-form")?.scrollIntoView({ behavior: "smooth", block: "center" });
                            }}
                          >
                            Edit
                          </button>
                          <button className="btn-ghost btn-sm" type="button" aria-label={`Remove ${i.symbol}`} onClick={() => setRemoveId(i.id)}>
                            Remove
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <h3 id="instrument-form" className="pt-2 text-[14px] font-semibold">{inst.id ? `Edit ${inst.symbol || "instrument"}` : "Add an instrument"}</h3>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {(["market", "symbol", "name", "exchange", "currency", "timezone", "sessionCutover", "tickSize", "pointValue", "lotSize"] as const).map((k) => (
            <label key={k} className="field">
              {{ market: "Market", symbol: "Symbol", name: "Name", exchange: "Exchange", currency: "Currency", timezone: "Time zone", sessionCutover: "Session starts the evening before at", tickSize: "Tick size", pointValue: "Value of 1 point per contract", lotSize: "Lot size" }[k]}
              <input className="input" value={inst[k] ?? ""} onChange={(e) => setInst({ ...inst, [k]: e.target.value })} />
            </label>
          ))}
          {(["costPerContract", "slippagePoints", "contracts", "capital"] as const).map((k) => (
            <label key={k} className="field">
              {{ costPerContract: "Round trip cost per contract", slippagePoints: "Slippage per market fill, points (an assumption unless you measured it)", contracts: "Contracts", capital: "Starting capital" }[k]}
              <input className="input" inputMode="decimal" value={inst[k] ?? ""} onChange={(e) => setInst({ ...inst, [k]: e.target.value })} />
            </label>
          ))}
          <label className="field">
            When a bar hits both stop and target
            <select className="input" value={inst.intrabar ?? ""} onChange={(e) => setInst({ ...inst, intrabar: e.target.value })}>
              <option value="">Not set (the agent asks)</option>
              <option value="stop_first">Stop first</option>
              <option value="target_first">Target first</option>
              <option value="skip">Skip the trade</option>
            </select>
          </label>
          <label className="field">
            Asset class
            <select className="input" value={inst.assetClass} onChange={(e) => setInst({ ...inst, assetClass: e.target.value })}>
              {ASSET.map((a) => <option key={a}>{a}</option>)}
            </select>
          </label>
        </div>
        {baseCostFor(inst.symbol ?? "") && (
          <div className="flex flex-wrap items-center gap-3">
            <button
              className="btn-ghost btn-sm"
              type="button"
              onClick={() => {
                const b = baseCostFor(inst.symbol ?? "")!;
                setInst({
                  ...inst, name: inst.name || b.name, exchange: inst.exchange || b.exchange, currency: b.currency, timezone: b.timezone, assetClass: b.assetClass,
                  tickSize: String(b.tickSize), pointValue: String(b.pointValue), costPerContract: String(b.costPerContract), slippagePoints: String(b.slippagePoints), costSource: b.source,
                });
              }}
            >
              Fill published costs for {(inst.symbol ?? "").toUpperCase()}
            </button>
            <span className="hint">Fills point value, tick, round trip cost and an assumed slippage from published sources. Check them, then save.</span>
          </div>
        )}
        {inst.costSource && <p className="hint whitespace-pre-wrap">Sources: {inst.costSource}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <button
            className="btn-primary"
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setNErr(null);
                setNMsg(null);
                const n = (v: string) => (v.trim() === "" ? null : Number(v));
                const r = await saveInstrument({
                  ...(inst.id ? { id: inst.id } : {}),
                  market: inst.market, symbol: inst.symbol, name: inst.name, assetClass: inst.assetClass as InstrumentInput["assetClass"],
                  exchange: inst.exchange, currency: inst.currency.toUpperCase(), timezone: inst.timezone, sessionCutover: inst.sessionCutover || null,
                  tickSize: n(inst.tickSize), pointValue: n(inst.pointValue), lotSize: n(inst.lotSize), notes: inst.notes ?? "",
                  costPerContract: n(inst.costPerContract ?? ""), slippagePoints: n(inst.slippagePoints ?? ""), contracts: n(inst.contracts ?? ""), capital: n(inst.capital ?? ""),
                  intrabar: (inst.intrabar || null) as InstrumentInput["intrabar"], costSource: inst.costSource ?? "",
                });
                if (!r.ok) return setNErr(r.error);
                log(`Instrument ${inst.id ? "saved" : "added"}: ${inst.market}/${inst.symbol}`);
                setNMsg(`${inst.symbol} ${inst.id ? "saved" : "added"}`);
                setInst(blankInst);
                router.refresh();
              })
            }
          >
            {inst.id ? "Save instrument" : "Add instrument"}
          </button>
          {inst.id && <button className="btn-ghost" type="button" onClick={() => setInst(blankInst)}>Cancel edit</button>}
          {nMsg && <Saved>{nMsg}</Saved>}
        </div>
        {nErr && <ErrorNote>{nErr}</ErrorNote>}
      </section>
    </div>
  );
}
