"use client";

import { use, useMemo, useState, useTransition } from "react";
import { optionExpiry, refreshHoldings } from "@/app/actions";
import type { ExpiryStrikes, Holdings, OptionExpiry, StoredSeries } from "@/lib/engine";
import { groupHoldings, parseFuture, type HoldingGroup } from "@/lib/holdings";
import { ErrorNote } from "./ui";

export type HoldingsResult = { data: Holdings; error: null } | { data: null; error: string };
const PAGE = 25;
const n = (v: number) => v.toLocaleString("en-US");
const mb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e5 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} KB`);

/** What is stored, one line per index or market. Only the open one is drawn, 25 rows at a time, so thousands of series stay quick. */
export function StoredData({ holdings, isAdmin, onUse }: { holdings: Promise<HoldingsResult>; isAdmin: boolean; onUse: (s: StoredSeries) => void }) {
  const { data, error } = use(holdings);
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const groups = useMemo(() => (data ? groupHoldings(data) : []), [data]);
  const refresh = () => start(async () => {
    const r = await refreshHoldings();
    setFailed(r.ok ? null : r.error);
  });
  const again = <button type="button" className="btn-ghost btn-sm" disabled={pending} onClick={refresh}>{pending ? "Reading…" : "Refresh"}</button>;

  if (!data) return <div className="space-y-2"><ErrorNote>{error}</ErrorNote>{again}</div>;
  return (
    <>
      {groups.length === 0 ? (
        <p className="leading-relaxed text-dim">
          No market data stored yet. {isAdmin ? "Add bars from a CSV file in the section below." : "Market data is added by the lab's administrator and shared with every account."}
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-[4px] border border-line">
          {groups.map((g) => (
            <li key={g.id}>
              <h3>
                <button type="button" aria-expanded={open === g.id} onClick={() => setOpen(open === g.id ? null : g.id)}
                  className="flex w-full cursor-pointer items-center gap-3 px-3 py-3 text-left transition-colors hover:bg-raise">
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"
                    className={`shrink-0 text-mute transition-transform ${open === g.id ? "rotate-90" : ""}`}><path d="M4 2l4 4-4 4" /></svg>
                  <span className="min-w-0 flex-1 sm:flex sm:items-baseline sm:gap-3">
                    <span className="block font-semibold sm:w-28 sm:shrink-0">{g.name}</span>
                    <span className="block text-[14.5px] text-dim">{g.summary}</span>
                  </span>
                  <span className="num shrink-0 text-[14.5px] text-dim">{mb(g.bytes)}</span>
                </button>
              </h3>
              {open === g.id && <Group group={g} onUse={onUse} />}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="hint">
          {groups.length > 0 && `${mb(groups.reduce((a, g) => a + g.bytes, 0))} in total. `}
          Read {data.as_of.slice(0, 16).replace("T", " ")} UTC.
          {data.uncounted > 0 && ` ${n(data.uncounted)} series are not fully counted yet. Refresh to count more.`}
        </p>
        {again}
      </div>
      {failed && <ErrorNote>{failed}</ErrorNote>}
    </>
  );
}

function Group({ group, onUse }: { group: HoldingGroup; onUse: (s: StoredSeries) => void }) {
  const [id, setId] = useState(group.kinds[0].id);
  const kind = group.kinds.find((k) => k.id === id) ?? group.kinds[0];
  return (
    <div className="space-y-3 border-t border-line bg-desk p-3">
      {group.kinds.length > 1 && (
        <div className="flex flex-wrap gap-1" role="group" aria-label={`${group.name} data`}>
          {group.kinds.map((k) => (
            <button key={k.id} type="button" aria-pressed={k === kind} className={`${k === kind ? "btn" : "btn-ghost"} btn-sm`} onClick={() => setId(k.id)}>
              {k.label} <span className="num text-mute">{n((k.series ?? k.expiries).length)}</span>
            </button>
          ))}
        </div>
      )}
      {kind.expiries ? <Expiries key={kind.id} name={group.name} expiries={kind.expiries} /> : <SeriesTable key={kind.id} label={kind.label} series={kind.series} onUse={onUse} />}
    </div>
  );
}

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  if (total <= PAGE) return null;
  return (
    <div className="flex items-center gap-2">
      <button type="button" className="btn-ghost btn-sm" disabled={page === 0} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="hint num" role="status">{n(page * PAGE + 1)} to {n(Math.min(total, (page + 1) * PAGE))} of {n(total)}</span>
      <button type="button" className="btn-ghost btn-sm" disabled={(page + 1) * PAGE >= total} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

function SeriesTable({ label, series, onUse }: { label: string; series: StoredSeries[]; onUse: (s: StoredSeries) => void }) {
  const [find, setFind] = useState("");
  const [page, setPage] = useState(0);
  const dated = series.some((s) => parseFuture(s.symbol)?.expiry);
  const q = find.replace(/\s/g, "").toUpperCase().replace(/[^A-Z0-9.-]/g, "_");     // M&M is stored as M_M
  const hits = useMemo(() => {
    if (!q) return series;
    // The symbol itself first, then those that start with the text, then those that contain it.
    const rank = (s: StoredSeries) => { const x = s.symbol.toUpperCase(); return x === q ? 0 : x.startsWith(q) ? 1 : 2; };
    return series.filter((s) => s.symbol.toUpperCase().includes(q)).sort((a, b) => rank(a) - rank(b));
  }, [series, q]);
  // A refresh can leave fewer rows than the page that was open.
  const at = Math.min(page, Math.max(0, Math.ceil(hits.length / PAGE) - 1));
  return (
    <>
      {series.length > PAGE && (
        <label className="field max-w-xs">
          {dated ? "Find an expiry, such as 2026-01" : `Find in ${label.toLowerCase()}`}
          <input className="input" type="search" value={find} onChange={(e) => { setFind(e.target.value); setPage(0); }} />
        </label>
      )}
      {hits.length === 0 ? <p className="text-[15px] text-dim">Nothing stored matches {find.trim()}.</p> : (
        <div className="relative overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>{dated ? "Expiry" : "Symbol"}</th><th>Timeframe</th><th className="text-right!">Bars</th><th className="text-right!">Sessions</th>
                <th>First bar (UTC)</th><th>Last bar (UTC)</th><th className="text-right!">Stored</th><th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {hits.slice(at * PAGE, (at + 1) * PAGE).map((s) => (
                <tr key={`${s.market}/${s.symbol}/${s.timeframe}`}>
                  <td className="font-medium">{(dated && parseFuture(s.symbol)?.expiry) || s.symbol}</td>
                  <td>{s.timeframe}</td>
                  {s.rows == null ? (
                    <><td className="num text-mute" colSpan={2}>not counted yet</td><td className="text-dim">{s.from_year}</td><td className="text-dim">{s.to_year}</td></>
                  ) : (
                    <><td className="num">{n(s.rows)}</td><td className="num">{n(s.sessions ?? 0)}</td><td className="text-dim">{s.first?.slice(0, 16)}</td><td className="text-dim">{s.last?.slice(0, 16)}</td></>
                  )}
                  <td className="num">{mb(s.bytes)}</td>
                  <td className="text-right"><button type="button" className="btn-ghost btn-sm" aria-label={`Look at bars of ${s.symbol} ${s.timeframe}`} onClick={() => onUse(s)}>Look at bars</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager page={at} total={hits.length} onPage={setPage} />
    </>
  );
}

function Expiries({ name, expiries }: { name: string; expiries: OptionExpiry[] }) {
  const years = useMemo(() => [...new Set(expiries.map((e) => e.expiry.slice(0, 4)))], [expiries]);
  const [picked, setYear] = useState(years[0]);
  const [page, setPage] = useState(0);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<{ expiry: string; data: ExpiryStrikes } | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const year = years.includes(picked) ? picked : years[0];
  const list = expiries.filter((e) => e.expiry.startsWith(year));
  const at = Math.min(page, Math.max(0, Math.ceil(list.length / PAGE) - 1));

  if (shown)
    return (
      <>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn-ghost btn-sm" onClick={() => setShown(null)}>Back to expiries</button>
          <p className="text-[14.5px] text-dim">
            <span className="font-medium text-text">{name} options, expiry {shown.expiry}.</span> {n(shown.data.strikes.length)} strikes, {n(shown.data.rows)} one minute bars, {shown.data.first.slice(0, 10)} to {shown.data.last.slice(0, 10)}.
          </p>
        </div>
        <div className="table-scroll max-h-96 overflow-auto rounded-[4px] border border-line">
          <table className="table">
            <thead><tr><th className="text-right!">Strike</th><th className="text-right!">Call bars</th><th className="text-right!">Call volume</th><th className="text-right!">Put bars</th><th className="text-right!">Put volume</th></tr></thead>
            <tbody>
              {shown.data.strikes.map((s) => (
                <tr key={s.strike}><td className="num font-medium">{n(s.strike)}</td><td className="num">{n(s.call_bars)}</td><td className="num">{n(s.call_volume)}</td><td className="num">{n(s.put_bars)}</td><td className="num">{n(s.put_volume)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  return (
    <>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Year of expiry">
        {years.map((y) => <button key={y} type="button" aria-pressed={y === year} className={`${y === year ? "btn" : "btn-ghost"} btn-sm num`} onClick={() => { setYear(y); setPage(0); }}>{y}</button>)}
      </div>
      <div className="relative overflow-x-auto">
        <table className="table">
          <thead><tr><th>Expiry</th><th className="text-right!">Stored</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {list.slice(at * PAGE, (at + 1) * PAGE).map((e) => (
              <tr key={`${e.market}/${e.expiry}`}>
                <td className="font-medium">{e.expiry}</td>
                <td className="num">{mb(e.bytes)}</td>
                <td className="text-right">
                  <button type="button" className="btn-ghost btn-sm" disabled={pending} aria-label={`Show strikes of ${e.expiry}`}
                    onClick={() => {
                      setLoading(e.expiry);
                      start(async () => {
                        const r = await optionExpiry({ market: e.market, underlying: e.underlying, expiry: e.expiry });
                        setError(r.ok ? null : r.error);
                        if (r.ok) setShown({ expiry: e.expiry, data: r.data });
                      });
                    }}>
                    {pending && loading === e.expiry ? "Reading…" : "Show strikes"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Pager page={at} total={list.length} onPage={setPage} />
    </>
  );
}
