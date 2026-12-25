"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { pct01 } from "@/lib/format";
import { useIndexTick } from "@/lib/live/indexTick";
import { ahead, buildModel, grid, GRID, place, race, simulate, STEPS, toSessions, type Grid, type Venue } from "@/lib/live/intraday";
import { spread } from "@/lib/live/paths";
import { sessionInput } from "@/lib/live/session";
import { MOST_PAGES } from "@/lib/live/candles";
import type { SessionBar } from "@/lib/live/sessionBars";
import { ErrorNote, Note } from "../ui";
import { Choice } from "./GarchPanel";

const MINUTE = 60_000;
const PATHS = 2000, DRAWN = 40, SEED = 7;
const BANDS = [0.05, 0.25, 0.5, 0.75, 0.95];

const price = (v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: v >= 1000 ? 0 : v >= 1 ? 2 : 5 });
const percent = (v: number) => `${Math.round(100 * v)}%`;
const date = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** The clock time at the end of step `k` of a session. India in IST, crypto in UTC. */
function clock(venue: Venue, g: Grid, k: number) {
  const { start, step } = g, m = (start + Math.min(step * k, GRID[venue].step * GRID[venue].slots)) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

type Read = { bars?: SessionBar[]; error?: string; login?: boolean };

/** Reads bars from `url`, then again every `every` milliseconds. A failed read keeps the last bars and says so. */
function useBars(url: string, every: number, paused: boolean): Read {
  const [state, set] = useState<Read & { url: string }>({ url: "" });
  useEffect(() => {
    if (!url || paused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let again = every;
      try {
        const res = await fetch(url, { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]) });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (res.ok && Array.isArray(body?.bars)) set({ url, bars: body.bars });
        else {
          set((old) => ({ url, bars: old.url === url ? old.bars : undefined, error: body?.error ?? "No prices came back.", login: body?.login }));
          if (res.status < 500) again = 0;
        }
      } catch {
        if (!controller.signal.aborted) set((old) => ({ url, bars: old.url === url ? old.bars : undefined, error: "The price request did not finish." }));
      }
      if (again && !controller.signal.aborted) timer = setTimeout(read, again);
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [url, every, paused]);
  return state.url === url ? state : {};
}

/** Draws again every `every` milliseconds, so the clock moves on even when no price arrives. */
function useNow(every: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}

/** GARCH(1,1) on daily closes: the variance of the next day after the last close. Asked once for each set of closes. */
function useGarch(closes: number[], daysPerYear: number) {
  const [state, set] = useState<{ key: string; variance?: number; error?: string }>({ key: "" });
  const key = closes.length ? `${daysPerYear}/${closes.length}/${closes[closes.length - 1]}/${closes[0]}` : "";
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const last = closes[closes.length - 1], now = Date.now();
    fetch("/api/live/forecast", {
      method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({
        closes: closes.slice(-1500), days_per_year: daysPerYear, now: new Date(now).toISOString(),
        // The engine also prices an expiry. Only its GARCH fit is used here.
        expiry: new Date(now + 7 * 86_400_000).toISOString(), forward: last, rate: 0, strikes: [last],
      }),
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        set(res.ok && body?.garch?.next_var > 0 ? { key, variance: body.garch.next_var } : { key, error: body?.error ?? "GARCH did not run." });
      })
      .catch(() => { if (!controller.signal.aborted) set({ key, error: "GARCH did not run." }); });
    return () => controller.abort();
    // The closes are read through `key`, which changes when they do.
  }, [key, daysPerYear]);
  return state.key === key ? state : { key };
}

/** Everything the two readings share: live bars, the day's size from GARCH and where the price is now. */
function useSession(where: Venue, symbol: string, paused: boolean, step: number = GRID[where].step) {
  const india = where === "india";
  const { query, profile } = sessionInput(where, "options", symbol);
  const g = grid(where, step), tf = g.step;
  // One Binance answer is 1000 bars, under the kept sessions at small sizes, so crypto reads back enough pages for them.
  const pages = india || step === GRID[where].step ? 1 : Math.min(MOST_PAGES, Math.ceil(((g.keep + 2) * g.slots) / 1000));
  const history = useBars(`/api/live/history?${query}&tf=${tf}${pages > 1 ? `&pages=${pages}` : ""}`, 10 * MINUTE, paused);
  // ICICI only goes back a few weeks (6 days of one minute bars), so older Indian sessions come from the store.
  const stored = useBars(india && profile ? `/api/live/stored?${profile}&tf=${tf}` : "", 60 * MINUTE, paused);
  const recent = useBars(india ? `/api/live/bars?${query}` : `/api/live/history?${query}&tf=${tf}&tail=1`, india ? 30_000 : 3_000, paused);
  const daily = useBars(`/api/live/history?${query}&tf=1440`, 30 * MINUTE, paused);
  const tick = useIndexTick(india ? symbol : "");
  const now = useNow(15_000);

  const sessions = useMemo(() => {
    if (!history.bars) return [];
    const fresh = recent.bars ?? [];
    // India's newest bars are one minute bars, so they replace whole days. Crypto's replace single bars.
    const days = new Set(fresh.map((b) => place(b.at, where, g).day)), times = new Set(fresh.map((b) => b.at));
    const kept = history.bars.filter((b) => (india ? !days.has(place(b.at, where, g).day) : !times.has(b.at)));
    // A stored day fills in only where ICICI has none, so ICICI's bars win on any day both hold.
    const held = new Set([...kept, ...fresh].map((b) => place(b.at, where, g).day));
    const older = (stored.bars ?? []).filter((b) => !held.has(place(b.at, where, g).day));
    return toSessions([...older, ...kept, ...fresh], where, g);
    // g follows step
  }, [history.bars, recent.bars, stored.bars, where, india, step]);

  const today = place(now, where, g).day, last = sessions[sessions.length - 1];
  const { slots, start, offset } = g;
  const minutes = (((now / MINUTE + offset) % 1440) + 1440) % 1440;
  const weekend = [0, 6].includes(new Date(`${today}T00:00:00Z`).getUTCDay());
  const open = !india || (!weekend && minutes >= start && minutes < start + GRID[where].step * GRID[where].slots);
  const live = !!last && open && last.day === today;
  const elapsed = live ? Math.min(Math.max((minutes - start) / step, 0), slots) : 0;
  const done = Math.floor(elapsed), part = elapsed - done;

  // Days the simulation may learn from, and the closes GARCH is fitted on: nothing from the day being simulated.
  const past = useMemo(() => (live ? sessions.filter((s) => s.day !== today) : sessions), [sessions, live, today]);
  const model = useMemo(() => buildModel(past, where, grid(where, step)), [past, where, step]);
  const closes = useMemo(() => {
    if (!daily.bars || !last) return [];
    const by = new Map(daily.bars.map((b) => [place(b.at, where).day, b.close]));
    // ICICI's daily bar can lag, so a finished session it does not have yet is closed from its own bars.
    const newest = [...by.keys()].sort().at(-1) ?? "";
    for (const s of sessions) if (s.day > newest && s.count >= g.full) by.set(s.day, s.close);
    return [...by].filter(([day]) => (live ? day < today : day <= last.day)).sort(([a], [b]) => a.localeCompare(b));
  }, [daily.bars, sessions, where, live, today, last]);
  const values = useMemo(() => closes.map(([, v]) => v), [closes]);
  const garch = useGarch(values.length >= 251 ? values : [], india ? 252 : 365);

  const lastBar = recent.bars?.[recent.bars.length - 1] ?? history.bars?.[history.bars.length - 1];
  const ticked = live && tick && now - tick.at < MINUTE && tick.at > (lastBar?.at ?? 0) ? tick.price : null;
  const spot = ticked ?? last?.close ?? null;
  // A one minute India bar is stamped at its start, so more than three minutes behind the clock means prices stopped.
  const behind = live && india && !ticked && !!lastBar && now - lastBar.at > 4 * MINUTE;
  const day = model && garch.variance ? garch.variance * model.inside : null;

  const login = history.login || recent.login || daily.login;
  const failed = history.error ?? recent.error ?? daily.error ?? garch.error;
  const waiting = !history.bars ? "Reading past bars…" : !model ? `Fewer than 10 full past sessions came back at ${g.step} minute bars, which is too few to simulate from.`
    : !daily.bars ? "Reading daily closes…" : values.length < 251 ? "GARCH needs at least 251 daily closes and fewer came back."
      : !day ? "Running GARCH…" : null;
  return {
    login, failed, waiting, model, day, spot, live, done, part, last, behind, lastBar, closes, now, g,
    noBarsToday: india && open && !!last && last.day !== today,
  };
}

type State = ReturnType<typeof useSession>;

function Problem({ state, label }: { state: State; label: string }) {
  if (state.login) return <section className="panel space-y-2" aria-label={label}><h3 className="font-semibold">{label}</h3><p className="hint">This needs today’s ICICI login, open or shut. <Link className="underline" href="/app/brokers">Open Brokers</Link></p></section>;
  if (state.failed && state.waiting) return <ErrorNote>{state.failed}</ErrorNote>;
  return <p className="panel hint" role="status">{state.waiting}</p>;
}

/** How big a usual session is by GARCH. Stands in on the GARCH tab while there are no option quotes. */
export function DaySize({ where, symbol, paused }: { where: Venue; symbol: string; paused: boolean }) {
  const state = useSession(where, symbol, paused);
  const { day, spot, live, last } = state;
  if (state.waiting || day == null || spot == null || !last) return <Problem state={state} label="Usual move by GARCH" />;
  const size = Math.sqrt(day);
  return (
    <section className="panel space-y-2" aria-label="Usual move by GARCH">
      <h3 className="text-heading font-semibold leading-snug">
        GARCH sizes {live ? "today" : "the next session"} at a usual move of ±{pct01(size, 2)}, about ±{price(spot * size)} points{where === "india" ? " from the open" : ""}.
      </h3>
      <p className="hint">From daily closes up to {date(state.closes[state.closes.length - 1][0])}. About 2 days in 3 should end inside it. It says how big, not which way, and has not been checked in this form.</p>
    </section>
  );
}

const W = 1000, H = 300;
const STEP_KEY = "tl-sim-step";

/** The bar size the simulation is rebuilt on, kept in this browser for each venue. */
function useStep(where: Venue): [number, (step: number) => void] {
  const base = GRID[where].step;
  const [step, setStep] = useState<number>(base);
  useEffect(() => {
    try { const saved = Number(localStorage.getItem(`${STEP_KEY}:${where}`)); if ((STEPS[where] as readonly number[]).includes(saved)) setStep(saved); } catch { /* keep the tested size */ }
  }, [where]);
  return [step, (next: number) => { setStep(next); try { localStorage.setItem(`${STEP_KEY}:${where}`, String(next)); } catch { /* nothing to remember it in */ } }];
}

function StepPicker({ where, step, pick }: { where: Venue; step: number; pick: (step: number) => void }) {
  const base = GRID[where].step;
  return (
    <div className="flex flex-wrap items-center gap-2 text-label text-dim">
      Bars
      <Choice label="Bar size the paths are built on" options={STEPS[where].map((m) => [m, m < 60 ? `${m}m` : `${m / 60}h`] as const)} value={step} onChange={pick} />
      {step !== base && <span className="chip text-caution">Untested: studied on {base} minute bars</span>}
    </div>
  );
}

/** Paths from the price now to the close, or for the whole next session when the market is shut. */
export function IntradaySim({ where, symbol, paused }: { where: Venue; symbol: string; paused: boolean }) {
  const [step, pickStep] = useStep(where);
  const state = useSession(where, symbol, paused, step);
  const { model, day, spot, live, done, last, g } = state;
  const { slots } = g;
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [target, setTarget] = useState("");
  const [stop, setStop] = useState("");
  // Time left changes a minute at a time, so the paths are not redrawn with every price.
  const part = Math.round(state.part * g.step) / g.step;
  const moves = last?.moves;

  const rest = useMemo(() => (model && day && moves ? ahead(model, day, live ? moves : [], live ? done : 0, live ? part : 0) : null), [model, day, moves, live, done, part]);
  const paths = useMemo(() => (model && rest?.vars.length ? simulate(model, rest.vars, PATHS, SEED) : null), [model, rest]);
  const bands = useMemo(() => paths && rest!.vars.map((_, i) => spread(paths.moves, i, BANDS)), [paths, rest]);
  // Set from the day's open alone, so it does not move while the price does.
  const morning = useMemo(() => {
    if (!model || !day) return null;
    const vars = model.weights.map((w) => w * day), all = simulate(model, vars, PATHS, SEED);
    return vars.map((_, i) => spread(all.moves, i, [0.05, 0.95]));
  }, [model, day]);

  const size = day ? Math.sqrt(day) : 0;
  const tick = where === "india" ? 5 : spot ? 10 ** Math.floor(Math.log10(spot) - 3) : 1;
  const half = spot ? Math.max(tick, Math.round((spot * size) / 2 / tick) * tick) : 0;
  const reward = Number(target) > 0 ? Number(target) : half, risk = Number(stop) > 0 ? Number(stop) : half;
  const buy = side === "buy";
  const upAt = spot ? spot + (buy ? reward : risk) : 0, downAt = spot ? spot - (buy ? risk : reward) : 0;
  const odds = useMemo(() => (paths && rest && spot && downAt > 0
    ? race(paths, rest.vars, Math.log(upAt / spot), Math.log(downAt / spot), buy ? "down" : "up", SEED) : null), [paths, rest, spot, upAt, downAt, buy]);

  if (state.waiting || !model || day == null || spot == null || !last || !rest || !paths || !bands || !morning) {
    return <div className="space-y-3"><StepPicker where={where} step={step} pick={pickStep} /><Problem state={state} label="Simulation to the close" /></div>;
  }

  const anchor = live ? last.open : spot;
  const end = bands[bands.length - 1], at = (m: number) => spot * Math.exp(m), from = (m: number) => anchor * Math.exp(m);
  const set = morning[morning.length - 1];
  const start = live ? done + part : 0;
  const x = (k: number) => (W * k) / slots;
  const ends = live ? [...Array(slots - done).keys()].map((i) => done + i + 1) : rest.vars.map((_, i) => i + 1);
  const seen = live ? [[0, last.open], ...last.closes.slice(0, done).flatMap((c, k) => (c == null ? [] : [[k + 1, c]])), [start, spot]] : [];
  const prices = [...seen.map(([, p]) => p), ...morning.flatMap(([lo, hi]) => [from(lo), from(hi)]), ...bands.flatMap((b) => [at(b[0]), at(b[4])]), upAt, downAt];
  const low = Math.min(...prices), high = Math.max(...prices);
  const y = (p: number) => H - 6 - ((H - 12) * (p - low)) / (high - low || 1);
  const line = (points: number[][]) => points.map(([k, p], i) => `${i ? "L" : "M"}${x(k).toFixed(1)},${y(p).toFixed(1)}`).join("");
  const fan = (values: number[]) => [[start, spot], ...values.map((m, i) => [ends[i], at(m)])];
  const area = (lo: number, hi: number) => `${line(fan(bands.map((b) => b[hi])))}L${[...fan(bands.map((b) => b[lo]))].reverse().map(([k, p]) => `${x(k).toFixed(1)},${y(p).toFixed(1)}`).join("L")}Z`;
  const cone = (i: number) => line([[0, anchor], ...morning.map((b, k) => [k + 1, from(b[i])])]);
  const inside = spot >= from(morning[Math.max(0, done - 1)][0]) && spot <= from(morning[Math.max(0, done - 1)][1]);
  const close = where === "india" ? "15:30" : "00:00 UTC";
  const heat = Math.sqrt(rest.heat);
  const zone = where === "india" ? "Asia/Kolkata" : "UTC";
  const stamp = state.lastBar ? new Date(state.lastBar.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone }) : "";

  return (
    <section className="panel space-y-3" aria-label="Simulation to the close">
      <StepPicker where={where} step={step} pick={pickStep} />
      <h3 className="text-heading font-semibold leading-snug">
        {live
          ? <>From {price(spot)}, 9 in 10 paths close between {price(at(end[0]))} and {price(at(end[4]))} today.</>
          : <>Next session: 9 in 10 paths close between {price(at(end[0]))} and {price(at(end[4]))}.</>}
      </h3>
      <p className="text-lead">
        {live
          ? <>Set at the open and not moved since: {price(from(set[0]))} to {price(from(set[1]))} at {close}. The price is {inside ? "inside" : "outside"} the cone drawn for this time. {done > 0 && <>Today is running at {heat.toFixed(1)} times its usual size.</>}</>
          : <>{where === "india" ? "The market is shut. These start at the last close and leave out the overnight gap, and will restart from the real open." : "No bars for today yet, so these start at the last price."}</>}
      </p>
      {state.noBarsToday && <p className="hint text-caution">ICICI has sent no bars for today, so this shows the next session. A holiday or a delayed feed would look like this.</p>}
      {state.behind && <p className="hint text-caution">The newest ICICI bar is from {stamp}. The price here may be old.</p>}
      {state.failed && <p className="hint text-caution">{state.failed}</p>}
      <div className="flex gap-2">
        <div className="num flex flex-col justify-between text-xs text-mute"><span>{price(high)}</span><span>{price(low)}</span></div>
        <svg className="h-72 min-w-0 grow" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Today's price, the cone set at the open and simulated paths to the close">
          <path d={area(0, 4)} className="fill-accent" opacity="0.12" />
          <path d={area(1, 3)} className="fill-accent" opacity="0.18" />
          {paths.moves.slice(0, DRAWN).map((p, i) => <path key={i} d={line(fan(p))} fill="none" className="stroke-mute" strokeOpacity="0.3" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
          {live && [0, 1].map((i) => <path key={i} d={cone(i)} fill="none" className="stroke-mute" strokeWidth="1.5" strokeDasharray="6 5" vectorEffect="non-scaling-stroke" />)}
          {([[buy ? upAt : downAt, "stroke-gain"], [buy ? downAt : upAt, "stroke-loss"]] as const).map(([p, colour]) =>
            <line key={colour} x1={x(start)} x2={W} y1={y(p)} y2={y(p)} className={colour} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
          {seen.length > 0 && <path d={line(seen)} fill="none" className="stroke-text" strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        </svg>
      </div>
      <div className="num flex justify-between text-xs text-mute"><span>{clock(where, g, 0)}</span><span>{clock(where, g, Math.round(slots / 2))}</span><span>{clock(where, g, slots)}</span></div>
      <p className="hint">{live && "Solid line: today’s price. Dashed: where 9 in 10 paths stayed as seen from the open. "}Shaded: from {live ? "the price now" : "the last close"}. Green line: your target. Red: your stop.</p>

      <div className="space-y-2 border-t border-line pt-3">
        <h4 className="font-semibold">Test a target and a stop</h4>
        <div className="flex flex-wrap items-end gap-4">
          <Choice label="Trade side" options={[["buy", "Buy"], ["sell", "Sell"]] as const} value={side} onChange={setSide} />
          <label className="field">Target, points
            <input className="input num !w-32" type="number" min="0" step="any" placeholder={String(half)} value={target} onChange={(e) => setTarget(e.target.value)} />
          </label>
          <label className="field">Stop, points
            <input className="input num !w-32" type="number" min="0" step="any" placeholder={String(half)} value={stop} onChange={(e) => setStop(e.target.value)} />
          </label>
        </div>
        {odds && <p className="text-title font-semibold leading-snug" role="status">
          {buy ? "Buy" : "Sell"} at {price(spot)}, {live ? "now" : "at the open"}: target first {percent(buy ? odds.up : odds.down)}, stop first {percent(buy ? odds.down : odds.up)}, neither by {close} {percent(odds.neither)}.
        </p>}
        <Note>These paths have no direction in them, so no target and stop makes money from them alone. They show whether a target can be reached in the time left and how often the stop goes first. A step that reaches both counts as the stop. To make money you need a reason to think price goes your way more often than this.</Note>
      </div>
      <p className="num text-[13px] text-mute">
        Newest bar {stamp}{where === "crypto" ? " UTC" : " IST"} · {PATHS.toLocaleString("en-IN")} paths. Day size: GARCH on {state.closes.length} daily closes to {date(state.closes[state.closes.length - 1][0])}, ±{pct01(size, 2)} (±{price(spot * size)} points){where === "india" ? " inside the session" : ""}. Shape through the day: {model.days} past sessions. How often the close lands inside these bands has not been checked against history.
      </p>
    </section>
  );
}
