"use client";

import { useEffect, useState } from "react";
import { num, pct01 } from "@/lib/format";
import { sessionDay } from "@/lib/live/session";
import {
  caseOf, MARKS, markTime, MATCHES, similarUrl, todayCheck, UNITS,
  type Case, type Match, type Ranges, type Similar, type Today, type Unit,
} from "@/lib/live/similar";
import type { SessionBar } from "@/lib/live/sessionBars";
import { LinePlot } from "../Plots";
import { ErrorNote, Metrics, Note, SectionHead } from "../ui";
import { useSeries } from "./useSeries";

const LIVE = "/api/live/bars?venue=india&product=cash&symbol=NIFTY";
const PAST = "/api/live/history?venue=india&product=cash&symbol=NIFTY&tf=5";

type Feed = { bars?: SessionBar[]; error?: string; login?: boolean };

/** Bars from the broker, read again every minute when `every`. A failed read keeps nothing: old prices are not live. */
function useFeed(url: string, every: boolean, paused: boolean): Feed {
  const [state, set] = useState<Feed>({});
  useEffect(() => {
    if (paused) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const r = await fetch(url, { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(45_000)]) });
        const data = await r.json();
        if (ctrl.signal.aborted) return;
        set(r.ok ? { bars: data.bars } : { error: data.error || "No prices returned.", login: data.login });
      } catch {
        if (!ctrl.signal.aborted) set({ error: "The price request did not finish." });
      }
      if (every && !ctrl.signal.aborted) timer = setTimeout(read, 60_000 - (Date.now() % 60_000) + 3000);
    }
    void read();
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [url, every, paused]);
  return state;
}

const signed = (x: number, places = 0) => `${x > 0 ? "+" : ""}${x.toFixed(places)}`;
const unitName = (u: Unit) => (u === "pct" ? "%" : u === "points" ? "points" : "× usual day");
const share = (k: number, n: number) => (n ? pct01(k / n, 0) : "—");

function Choice<T extends string>({ label, options, value, set }: { label: string; options: readonly (readonly [T, string])[]; value: T; set: (v: T) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-24 flex-none text-label text-mute">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap rounded-[var(--r-ctl)] border border-line-strong p-0.5">
        {options.map(([k, name]) => <button key={k} type="button" aria-pressed={k === value} onClick={() => set(k)} className={`h-8 cursor-pointer rounded-[4px] px-3 text-label ${k === value ? "bg-accent-soft font-semibold text-accent" : "text-dim hover:text-text"}`}>{name}</button>)}
      </div>
    </div>
  );
}

/** A case typed by hand, for when the market is shut or to ask "what if". */
function WhatIf({ start, match, ask }: { start: Case; match: Match; ask: (c: Case) => void }) {
  const [gap, setGap] = useState(String(Math.round(start.gap)));
  const [move, setMove] = useState(String(Math.round(start.move)));
  const [mark, setMark] = useState(start.mark);
  const moved = match === "since_open" ? "Move since open" : match === "from_prev" ? "Move since yesterday" : "Move in last 15 min";
  const ready = gap.trim() !== "" && Number.isFinite(Number(gap)) && (mark === 0 || (move.trim() !== "" && Number.isFinite(Number(move))));
  return (
    <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); if (ready) ask({ mark, gap: Number(gap), move: mark ? Number(move) : 0, prev: start.prev }); }}>
      <label className="text-label text-dim">Gap, points (minus is down)<input className="input num mt-1 !w-32" inputMode="decimal" value={gap} onChange={(e) => setGap(e.target.value)} /></label>
      <label className="text-label text-dim">Time<select className="input num mt-1 !w-28" value={mark} onChange={(e) => setMark(Number(e.target.value))}>{Array.from({ length: MARKS }, (_, k) => <option key={k} value={k}>{markTime(k)}</option>)}</select></label>
      {mark > 0 && <label className="text-label text-dim">{moved}, points<input className="input num mt-1 !w-32" inputMode="decimal" value={move} onChange={(e) => setMove(e.target.value)} /></label>}
      <button type="submit" className="btn-primary" disabled={!ready}>Look it up</button>
    </form>
  );
}

/** The ranges a past day had to fall in. They are shown in full and can be changed. */
function Matched({ data, custom, use }: { data: Similar; custom: boolean; use: (r: Ranges) => void }) {
  const text = (b: [number, number] | null) => (b ? b.map((x) => String(Math.round(x * 1000) / 1000)) : ["", ""]);
  const [gap, setGap] = useState(text(data.used.gap));
  const [move, setMove] = useState(text(data.used.move));
  const pair = (v: string[]): [number, number] | undefined => (v.every((x) => x.trim() !== "" && Number.isFinite(Number(x))) ? [Number(v[0]), Number(v[1])] : undefined);
  const row = (label: string, v: string[], set: (v: string[]) => void) => (
    <div className="flex flex-wrap items-center gap-2 text-label">
      <span className="w-40 text-dim">{label}</span>
      {[0, 1].map((i) => <input key={i} className="input num !h-9 !w-24" inputMode="decimal" aria-label={`${label}, ${i ? "highest" : "lowest"}`} value={v[i]} onChange={(e) => set(v.map((x, j) => (j === i ? e.target.value : x)))} />)}
      <span className="text-mute">{unitName(data.unit)}</span>
    </div>
  );
  const moved = data.match === "since_open" ? "Move since open" : data.match === "from_prev" ? "Move since yesterday" : "Last 15 minutes";
  return (
    <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); use({ gap: data.used.gap ? pair(gap) : undefined, move: data.used.move ? pair(move) : undefined }); }}>
      <p className="text-label text-mute">A past day counts if, at {data.time}, it was in these ranges.</p>
      {data.used.gap && row("Gap", gap, setGap)}
      {data.used.move && row(moved, move, setMove)}
      <div className="flex gap-2">
        <button type="submit" className="btn btn-sm">Use these ranges</button>
        {custom && <button type="button" className="btn btn-sm" onClick={() => use({})}>Back to the usual ranges</button>}
      </div>
    </form>
  );
}

const VERDICT = {
  too_few: ["Too few days to say", "text-caution"], usual: ["No real difference from any other day", "text-dim"],
  more_up: ["Up more often than usual", "text-gain"], more_down: ["Down more often than usual", "text-loss"],
} as const;

const BY = { pct: "By percent", points: "By points", usual: "By usual day size" } as const;
const ranged = (u: Unit, b: [number, number] | null) => (b ? `${b.map((x) => (u === "points" ? signed(x) : signed(x, 2))).join(" to ")}${u === "points" ? " points" : u === "pct" ? "%" : ""}` : "");

function Answer({ data: d }: { data: Similar }) {
  /** A move as points at the case's level, and as percent. */
  const both = (pct: number | null) => (pct === null ? "—" : `${signed((pct / 100) * d.price)} · ${signed(pct, 2)}%`);
  const at = (s: Similar["both"][number], key: string) => s.horizons.find((h) => h.key === key);
  return (
    <div className="space-y-6">
      <div className="grid gap-3 md:grid-cols-2">
        {d.both.map((s) => {
          const close = at(s, "close")!;
          const [verdict, tone] = VERDICT[close.verdict];
          return (
            <section key={s.unit} aria-label={BY[s.unit]} className="rounded-[var(--r-pane)] border border-line bg-panel px-4 py-3">
              <h3 className="text-label text-mute">{BY[s.unit]}{s.used.gap && `: gap ${ranged(s.unit, s.used.gap)}`}{s.used.move && `, move ${ranged(s.unit, s.used.move)}`}</h3>
              {s.n ? <>
                <p className="mt-1 text-heading font-semibold leading-snug">{s.n} past {s.n === 1 ? "day" : "days"} looked like this at {d.time}. Nifty then closed higher on {close.up} ({share(close.up, close.n)}). On all days it did {pct01(close.base_up, 0)}.</p>
                <p className={`mt-1 text-body font-semibold ${tone}`}>{verdict}</p>
              </> : <p className="mt-1 text-heading font-semibold">No past day matched. Make a range wider.</p>}
            </section>
          );
        })}
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Higher than at {d.time}</th>{d.both.map((s) => <th key={s.unit} className="text-right">{BY[s.unit]}</th>)}<th className="text-right">All days</th></tr></thead>
          <tbody>
            {d.horizons.map((h) => (
              <tr key={h.key}>
                <td>{h.label}{h.key !== "close" && <span className="text-mute"> to {h.until}</span>}</td>
                {d.both.map((s) => {
                  const x = at(s, h.key);
                  return <td key={s.unit} className="num text-right font-semibold">{x ? share(x.up, x.n) : "—"} <span className="font-normal text-mute">{x?.n ? `${x.up} of ${x.n}` : ""}</span></td>;
                })}
                <td className="num text-right">{pct01(h.base_up, 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {d.n > 0 && <Detail data={d} both={both} />}

      <Note>
        This counts what happened; it is not a tested edge. If you try many times and ranges, some will look different by luck alone.
        History is {d.history.days} Nifty days, {d.history.first} to {d.history.last}, without 18 November 2024 to 9 July 2025, which are kept unseen for your final exam.
        The gap is measured from yesterday&apos;s last traded price (15:30), which can differ from the official close your broker shows.
        Points are worked at a Nifty level of {num(d.price)}.
      </Note>
    </div>
  );
}

/** Everything else about the days matched one way. */
function Detail({ data: d, both }: { data: Similar; both: (pct: number | null) => string }) {
  const close = d.horizons[d.horizons.length - 1];
  return (
    <div className="space-y-6">
      <section>
        <SectionHead title={`How far they moved, ${BY[d.unit].toLowerCase()} (${d.n} days)`} />
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>From {d.time}</th><th className="text-right">Middle move</th><th className="text-right">8 in 10 ended between</th></tr></thead>
            <tbody>
              {d.horizons.map((h) => (
                <tr key={h.key}>
                  <td>{h.label}</td>
                  <td className="num text-right">{both(h.median)}</td>
                  <td className="num text-right">{both(h.p10)} <span className="text-mute">and</span> {both(h.p90)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {d.path.median.length > 1 && (
        <LinePlot title={`Where those days went after ${d.time}, in points`} labels={d.path.times}
          values={d.path.median.map((x) => (x / 100) * d.price)}
          band={{ low: d.path.p25.map((x) => (x / 100) * d.price), high: d.path.p75.map((x) => (x / 100) * d.price) }}
          other={{ name: "Days like this", other: "All days", values: d.path.base.map((x) => (x / 100) * d.price) }}
          hint="The line is the middle day of the matches; half of them stayed inside the shading. It is not a path any one day took." />
      )}

      <Metrics items={[
        { label: "Furthest rise before close", value: both(d.reach.up), note: `middle day. All days ${both(d.reach.base_up)}` },
        { label: "Furthest fall before close", value: both(d.reach.down), note: `middle day. All days ${both(d.reach.base_down)}` },
        { label: "Came to yesterday's last price", value: share(d.yesterday.touched, d.yesterday.n), note: `${d.yesterday.touched} of ${d.yesterday.n} after ${d.time}. All days ${pct01(d.yesterday.base, 0)}` },
        ...close.halves.map((h, i) => ({ label: `Closed higher, ${i ? "newer" : "older"} years`, value: share(h.up, h.n), note: `${h.up} of ${h.n}, ${h.first.slice(0, 4)} to ${h.last.slice(0, 4)}. All days ${h.base_up === null ? "—" : pct01(h.base_up, 0)}` })),
      ]} />

      <section>
        <SectionHead title="The latest days that matched" />
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Day</th><th className="text-right">Gap</th>{d.mark > 0 && <th className="text-right">Open to {d.time}</th>}<th className="text-right">{d.time} to close</th></tr></thead>
            <tbody>
              {d.recent.map((r) => (
                <tr key={r.date}>
                  <td className="num !text-left">{r.date}</td>
                  <td className="num text-right">{signed(r.gap, 2)}%</td>
                  {d.mark > 0 && <td className="num text-right">{signed(r.since_open, 2)}%</td>}
                  <td className={`num text-right ${r.rest > 0 ? "text-gain" : "text-loss"}`}>{signed(r.rest, 2)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

    </div>
  );
}

/** "If this happened, what came next", counted on past Nifty days. Today's case follows the feed; any other can be typed. */
export function SimilarDays({ nifty, paused }: { nifty: boolean; paused: boolean }) {
  return nifty ? <Finder paused={paused} /> : <p className="hint">Similar days is for Nifty 50 only so far. Pick it on the left.</p>;
}

function Finder({ paused }: { paused: boolean }) {
  const [unit, setUnit] = useState<Unit>("pct");
  const [match, setMatch] = useState<Match>("since_open");
  const [typed, setTyped] = useState<Case | null>(null);
  const [own, setOwn] = useState<{ key: string; ranges: Ranges }>({ key: "", ranges: {} });
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = useFeed(LIVE, true, paused);
  // Yesterday's last price is read again when the date changes, so a page left open overnight does not keep an old one.
  const past = useFeed(`${PAST}&at=${now ? sessionDay(now, true) : ""}`, false, paused);
  const today: Today | null = now && !paused ? todayCheck(minutes.bars ?? [], past.bars ?? [], now) : null;
  const live = today && caseOf(today, match);
  const asked = typed ?? live;
  const key = asked ? [asked.mark, unit, match, asked.gap, asked.move].join("|") : "";
  const ranges = own.key === key ? own.ranges : {};
  const { data, error } = useSeries<Similar>(asked ? similarUrl(asked, unit, match, ranges) : "");
  const waiting = !asked && !paused && !minutes.error && !past.error && (!minutes.bars || !past.bars);

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-label="The case asked about">
        {typed ? (
          <p className="flex flex-wrap items-center gap-3 text-title font-semibold">
            Your own case: gap {signed(typed.gap)} points{typed.mark > 0 && `, then ${signed(typed.move)} points`} at {markTime(typed.mark)}
            <button type="button" className="btn btn-sm" onClick={() => setTyped(null)}>Back to today</button>
          </p>
        ) : live && today ? (
          <p className="text-title font-semibold">
            Today at {markTime(live.mark)}: gap <span className="num">{signed(live.gap)}</span> points{live.mark > 0 && <>, then <span className="num">{signed(live.move)}</span> {match === "since_open" ? "since the open" : match === "from_prev" ? "since yesterday" : "in the last 15 minutes"}</>}.
            <span className="ml-2 text-label font-normal text-mute">Updates every 15 minutes.</span>
          </p>
        ) : (
          <p className="text-lead text-dim" role="status">
            {waiting ? "Reading today's prices." : paused ? "Paused." : minutes.error || past.error || "No full session for today on the feed yet, so nothing is shown as today. Type a case below."}
            {(minutes.login || past.login) && <> <a className="underline" href="/app/brokers">Open Brokers</a></>}
          </p>
        )}
        <Choice label="Details for" options={UNITS} value={unit} set={setUnit} />
        <Choice label="Match on" options={MATCHES} value={match} set={(m) => { setMatch(m); setTyped(null); }} />
        <details className="rounded-[var(--r-pane)] border border-line" open={!waiting && !live ? true : undefined}>
          <summary className="cursor-pointer px-4 py-3 text-body font-medium">What if: type a gap and a time</summary>
          <div className="px-4 pb-4"><WhatIf key={`${match}:${live ? live.mark : ""}`} start={asked ?? { mark: 0, gap: 65, move: 0 }} match={match} ask={setTyped} /></div>
        </details>
      </section>

      {error ? <ErrorNote>{error}</ErrorNote>
        : data ? <>
          <details className="rounded-[var(--r-pane)] border border-line">
            <summary className="cursor-pointer px-4 py-3 text-body font-medium">Which days count as similar ({UNITS.find(([u]) => u === data.unit)![1].toLowerCase()})</summary>
            <div className="px-4 pb-4"><Matched key={key} data={data} custom={own.key === key} use={(r) => setOwn(r.gap || r.move ? { key, ranges: r } : { key: "", ranges: {} })} /></div>
          </details>
          <Answer data={data} />
        </>
        : asked && <p className="hint" role="status">Reading past days. The first look can take a minute.</p>}
    </div>
  );
}
