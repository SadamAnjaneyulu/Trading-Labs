"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { deleteStrategy, saveStrategy, type StrategyInput } from "@/app/actions";
import { DESK_METRICS, MARKETS, STAGES, type DeskMetrics, type Validation } from "@/lib/constants";
import { STRATEGY_CHANGED } from "./AgentChat";
import { BacktestRulesButton } from "./BacktestRulesButton";
import { useOutput } from "./Output";
import Link from "next/link";
import { ErrorNote, Saved } from "./ui";

type Init = Omit<StrategyInput, "backtest" | "forward" | "validation"> & {
  backtest: DeskMetrics;
  forward: DeskMetrics;
  validation: Validation;
};

type Source = string | undefined;

/** Where a stored number came from, so a typed one from before is never mistaken for a result. */
function From({ source }: { source: Source }) {
  if (!source) return <span className="text-[13px] text-mute">no source recorded</span>;
  if (source === "import") return <span className="text-[13px] text-mute">imported trades</span>;
  return (
    <Link href={`/app/runs/${source}`} className="text-[13px] text-dim underline">
      stored run
    </Link>
  );
}

function Value({ label, value, source }: { label: string; value: string | null; source: Source }) {
  return (
    <div>
      <dt className="text-[14.5px] text-mute">{label}</dt>
      <dd className="num text-[15px]">{value ?? <span className="text-mute">not filled</span>}</dd>
      {value !== null && <dd>{<From source={source} />}</dd>}
    </div>
  );
}

function Metrics({ value, source }: { value: DeskMetrics; source: Source }) {
  return (
    <dl className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
      {DESK_METRICS.map((m) => {
        const v = value[m.key];
        const text = m.key === "pf" && value.pfInfinite ? "Infinite" : v == null ? null : v.toFixed(m.dp);
        return <Value key={m.key} label={`${m.label}${m.unit ? ` (${m.unit})` : ""}`} value={text} source={source} />;
      })}
    </dl>
  );
}

const CHECKS = [
  ["trials", "Combinations searched"],
  ["dsr", "DSR (0 to 1)"],
  ["pbo", "PBO (0 to 1)"],
  ["wfe", "Walk forward efficiency"],
  ["null", "Null percentile (%)"],
  ["top5", "Top 5 trades share (%)"],
] as const;

/** `agent` shows the button that hands the strategy to the research agent. */
export function StrategyForm({ init, created = false, agent = false }: { init: Init; created?: boolean; agent?: boolean }) {
  const router = useRouter();
  const { log } = useOutput();
  const [s, setS] = useState<Init>(init);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(created);
  const [savedText, setSavedText] = useState(created ? "Strategy created" : "Changes saved");
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  // The agent can change this strategy while it is open. A clean form takes the new copy; an edited one must not overwrite it.
  const [conflict, setConflict] = useState(false);
  const [syncFrom, setSyncFrom] = useState<Init | null>(null); // the copy held when the change arrived
  const [revision, setRevision] = useState(0); // remounts the inputs, which keep their own text
  useEffect(() => {
    const changed = (e: Event) => {
      if (!init.id || (e as CustomEvent).detail !== init.id) return;
      if (dirty) setConflict(true);
      else {
        setSyncFrom(init);
        router.refresh();
      }
    };
    window.addEventListener(STRATEGY_CHANGED, changed);
    return () => window.removeEventListener(STRATEGY_CHANGED, changed);
  }, [init, dirty, router]);
  useEffect(() => {
    if (!syncFrom || init === syncFrom) return;
    setSyncFrom(null);
    if (dirty) setConflict(true);
    else {
      setS(init);
      setRevision((n) => n + 1);
    }
  }, [init, syncFrom, dirty]);
  const touch = () => {
    setSaved(false);
    setDirty(true);
  };
  const set = <K extends keyof Init>(k: K, v: Init[K]) => {
    touch();
    setS((p) => ({ ...p, [k]: v }));
  };
  const setV = <K extends keyof Validation>(k: K, v: Validation[K]) => {
    touch();
    setS((p) => ({ ...p, validation: { ...p.validation, [k]: v } }));
  };

  const save = async (): Promise<boolean> => {
    setError(null);
    if (conflict || syncFrom) {
      setError("The agent changed this strategy while you were editing. Copy your edits, reload the page, then save.");
      return false;
    }
    try {
      // Only the judgements are sent. The server ignores any number from this form.
      const { cost, cross, oos } = s.validation;
      const r = await saveStrategy({ ...s, backtest: {}, forward: {}, validation: { cost, cross, oos } } as StrategyInput);
      if (!r.ok) {
        setError(r.error);
        return false;
      }
      log(`${s.id ? "Saved" : "Created"} strategy: ${s.name}`);
      setDirty(false);
      setSavedText(s.id ? "Changes saved" : "Strategy created");
      setSaved(true);
      if (!s.id) router.replace(`/app/strategies/${r.data.id}?created=1`);
      else router.refresh();
      return true;
    } catch {
      setError("Could not save the strategy. Try again.");
      return false;
    }
  };

  /** The agent is sent what is on screen, so save it first: the record and the test then say the same thing. */
  const saveBeforeTest = async () => {
    if (!form.current?.reportValidity()) return false;
    if (s.id && !dirty) return true;
    return new Promise<boolean>((done) => start(async () => done(await save())));
  };

  const remove = () => {
    if (!s.id) return;
    start(async () => {
      const r = await deleteStrategy(s.id!);
      if (!r.ok) {
        setConfirming(false);
        return setError(r.error);
      }
      log(`Deleted strategy: ${s.name}`);
      router.replace("/app/strategies");
    });
  };

  const text = (k: "hypothesis" | "mechanism" | "rules" | "falsify" | "notes", label: string, rows = 3) => (
    <label className="field">
      {label}
      <textarea className="input" rows={rows} value={s[k] ?? ""} onChange={(e) => set(k, e.target.value)} />
    </label>
  );

  return (
    <form
      key={revision}
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => void (await save()));
      }}
      className="space-y-5"
    >
      <section className="panel space-y-4">
        <h2 className="panel-title">Strategy</h2>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="field">
            Name
            <input className="input" required maxLength={120} value={s.name} onChange={(e) => set("name", e.target.value)} />
          </label>
          <label className="field">
            Market
            <select className="input" value={s.market} onChange={(e) => set("market", e.target.value as Init["market"])}>
              {MARKETS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Stage
            <select className="input" value={s.stage} onChange={(e) => set("stage", e.target.value as Init["stage"])}>
              {STAGES.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Instruments
            <input className="input" placeholder="NIFTY weekly options, MNQ, BTCUSDT" value={s.instrument ?? ""} onChange={(e) => set("instrument", e.target.value)} />
          </label>
          <label className="field">
            Execution timeframe
            <input className="input" placeholder="5m" value={s.timeframe ?? ""} onChange={(e) => set("timeframe", e.target.value)} />
          </label>
          <label className="field">
            Prop firm or account
            <input className="input" value={s.account ?? ""} onChange={(e) => set("account", e.target.value)} />
          </label>
        </div>
      </section>

      <section className="panel space-y-4">
        <h2 className="panel-title">Hypothesis to falsification</h2>
        {text("hypothesis", "Hypothesis", 2)}
        {text("mechanism", "Mechanism: why should this edge exist?", 2)}
        {text("rules", "Exact rules: entry, exit, stop, target, sizing, session, costs, slippage", 4)}
        {text("falsify", "Falsification: which result kills it?", 2)}
      </section>

      <section className="panel">
        <h2 className="panel-title">Backtest metrics</h2>
        <Metrics value={s.backtest} source={s.validation.from?.backtest} />
        <p className="hint mt-3">
          Filled only by a test: attach a stored run from <Link href="/app/runs" className="underline">Runs</Link>, or import a trade list in Import trades.
        </p>
      </section>

      <section className="panel">
        <h2 className="panel-title">Validation evidence</h2>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          {CHECKS.map(([k, label]) => (
            <Value key={k} label={label} value={s.validation[k] == null ? null : String(Number(s.validation[k]!.toFixed(4)))} source={s.validation.from?.[k]} />
          ))}
        </dl>
        <p className="hint mt-3">
          Attached runs and the Robustness page fill these. The three below are your own judgement, except that a run marks out of sample contaminated
          when the window had been looked at before.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <label className="field">
            Cost and slippage stress
            <select className="input" value={s.validation.cost ?? ""} onChange={(e) => setV("cost", e.target.value as Validation["cost"])}>
              <option value="">Not tested</option>
              <option value="pass">Edge survives</option>
              <option value="fail">Edge disappears</option>
            </select>
          </label>
          <label className="field">
            Cross market on a frozen copy
            <select className="input" value={s.validation.cross ?? ""} onChange={(e) => setV("cross", e.target.value as Validation["cross"])}>
              <option value="">Not tested</option>
              <option value="na">Not expected to transfer</option>
              <option value="pass">Holds</option>
              <option value="fail">Fails</option>
            </select>
          </label>
          <label className="field">
            Locked out of sample
            <select className="input" disabled={Boolean(s.validation.from?.oos)} value={s.validation.oos ?? ""} onChange={(e) => setV("oos", e.target.value as Validation["oos"])}>
              <option value="">Not run</option>
              <option value="untouched">Run once, untouched</option>
              <option value="fail">Run once, failed</option>
              <option value="contaminated">Contaminated, not independent evidence</option>
            </select>
            {s.validation.from?.oos && <From source={s.validation.from.oos} />}
          </label>
        </div>
      </section>

      <section className="panel">
        <h2 className="panel-title">Forward results, paper or live</h2>
        <Metrics value={s.forward} source={s.validation.from?.forward} />
        {s.forward.since && <p className="num mt-2 text-[14.5px] text-dim">Forward since {s.forward.since}</p>}
        <p className="hint mt-3">Filled by saving a forward trade list in Import trades.</p>
      </section>

      <section className="panel">
        {text("notes", "Notes", 3)}
      </section>

      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="sticky bottom-12 z-10 -mx-1 flex flex-wrap items-center gap-3 rounded-[var(--r-ctl)] border border-line bg-desk/95 px-4 py-3 backdrop-blur">
        <button className={agent ? "btn" : "btn-primary"} type="submit" disabled={pending}>
          {pending && !confirming ? "Saving" : s.id ? "Save changes" : "Create strategy"}
        </button>
        {!s.id && (
          <Link href="/app/strategies" className="btn-ghost">
            Cancel
          </Link>
        )}
        {agent && <BacktestRulesButton s={s} before={saveBeforeTest} disabled={pending} />}
        {saved && !dirty && <Saved>{savedText}</Saved>}
        {dirty && s.id && <span className="text-[14.5px] text-mute">Unsaved changes</span>}
        {s.id && (
          <span className="ml-auto flex items-center gap-2">
            {confirming ? (
              <>
                <span className="text-[14.5px] text-dim">Delete this strategy and its ledger for good?</span>
                <button className="btn-danger btn-sm" type="button" onClick={remove} disabled={pending}>
                  {pending ? "Deleting" : "Delete for good"}
                </button>
                <button className="btn-ghost btn-sm" type="button" onClick={() => setConfirming(false)} disabled={pending}>
                  Keep it
                </button>
              </>
            ) : (
              <button className="btn-danger btn-sm" type="button" onClick={() => setConfirming(true)} disabled={pending}>
                Delete strategy
              </button>
            )}
          </span>
        )}
      </div>
    </form>
  );
}
