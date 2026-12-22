import "server-only";
import { Sandbox } from "@vercel/sandbox";

/**
 * Runs AI written Python strategy code in a Vercel Sandbox (a throwaway micro VM), never in the app or the engine.
 *
 * - A base sandbox with numpy and pandas is built once and kept stopped as a snapshot.
 * - Each run forks it with no network access, writes the bars and the code, runs it with a time limit,
 *   reads back the trades and throws the fork away.
 * - The code only produces trades. The engine computes every metric, so the numbers use the same
 *   definitions as the rest of the desk.
 *
 * On the Hobby plan Sandbox is free within its monthly allowance and pauses instead of charging.
 */

const BASE = "tl-python-base";
const DIR = "/vercel/sandbox";
const RUN_TIMEOUT_MS = 120_000;
const MAX_TRADES_BYTES = 4_000_000;

const HARNESS = `import json, os, math, sys, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
os.remove("bars.csv")  # so the code cannot read later bars from disk
bars["ts"] = pd.to_datetime(bars["ts"], utc=True)
bars["session_date"] = pd.to_datetime(bars["session_date"]).dt.date
ex = json.load(open("execution.json"))
ns = {"__name__": "strategy"}
try:
    exec(compile(open("strategy.py").read(), "strategy.py", "exec"), ns)
    fn = ns.get("strategy")
    if not callable(fn):
        raise ValueError("strategy.py must define strategy(bars, ex)")
    out = fn(bars.copy(), dict(ex))
    rows = []
    for t in list(out or []):
        ts, pnl = str(t["exit_time"]), float(t["pnl"])
        if not math.isfinite(pnl):
            raise ValueError("a trade has a pnl that is not a finite number")
        rows.append(f"{ts},{pnl}")
    open("trades.csv", "w").write("\\n".join(rows))
    print(json.dumps({"ok": True, "trades": len(rows)}))
except Exception as e:
    print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-1500:]}))
`;

async function baseSandbox(): Promise<void> {
  try {
    await Sandbox.get({ name: BASE });
    return;
  } catch {
    /* not built yet */
  }
  const sb = await Sandbox.create({
    name: BASE,
    persistent: true,
    snapshotExpiration: 0,
    keepLastSnapshots: { count: 1 },
    timeout: 10 * 60_000,
    resources: { vcpus: 2 },
    networkPolicy: { allow: ["pypi.org", "files.pythonhosted.org"] },
  });
  const r = await sb.runCommand({ cmd: "bash", args: ["-lc", `python3 -m venv ${DIR}/venv && ${DIR}/venv/bin/pip install --quiet numpy pandas`] });
  if (r.exitCode !== 0) {
    const err = (await r.stderr()).slice(-500);
    await sb.delete().catch(() => null);
    throw new Error(`Could not prepare the Python sandbox: ${err}`);
  }
  await sb.stop();
}

/**
 * Check mode: the same strategy run on the full bars, then on the bars cut before each cut session,
 * all in one fork. The web app compares the trades (lib/research/lookahead.ts).
 */
const CHECK_HARNESS = `import json, os, math, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
os.remove("bars.csv")  # so the code cannot read later bars from disk
bars["ts"] = pd.to_datetime(bars["ts"], utc=True)
bars["session_date"] = pd.to_datetime(bars["session_date"]).dt.date
ex = json.load(open("execution.json"))
cuts = json.load(open("cuts.json"))
ex["params"] = json.load(open("params.json"))
ns = {"__name__": "strategy"}

def run(frame):
    out = ns["strategy"](frame.copy(), dict(ex))
    rows = []
    for t in list(out or []):
        pnl = float(t["pnl"])
        if not math.isfinite(pnl):
            raise ValueError("a trade has a pnl that is not a finite number")
        rows.append([str(t["exit_time"]), pnl])
    return rows

res = {"ok": True, "full": None, "cuts": []}
try:
    exec(compile(open("strategy.py").read(), "strategy.py", "exec"), ns)
    if not callable(ns.get("strategy")):
        raise ValueError("strategy.py must define strategy(bars, ex)")
    res["full"] = run(bars)
except Exception as e:
    res = {"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-1500:]}
if res["ok"]:
    for c in cuts:
        sub = bars[bars["session_date"] < pd.Timestamp(c).date()]
        item = {"cut": c, "last_ts": sub["ts"].iloc[-1].isoformat() if len(sub) else None, "trades": []}
        try:
            item["trades"] = run(sub) if len(sub) else []
        except Exception as e:
            item["error"] = f"{type(e).__name__}: {e}"
        res["cuts"].append(item)
open("check.json", "w").write(json.dumps(res))
print(json.dumps({"ok": res["ok"], "error": res.get("error"), "trace": res.get("trace")}))
`;

/** Grid mode: the strategy once per parameter combination, ex["params"] set to that combination. */
const GRID_HARNESS = `import copy, json, math, os, time, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
os.remove("bars.csv")  # so the code cannot read later bars from disk
bars["ts"] = pd.to_datetime(bars["ts"], utc=True)
bars["session_date"] = pd.to_datetime(bars["session_date"]).dt.date
ex = json.load(open("execution.json"))
combos = json.load(open("combos.json"))
ns = {"__name__": "strategy"}
deadline = time.monotonic() + 105
res = {"ok": True, "total": len(combos), "trades": []}
chars = 0
try:
    exec(compile(open("strategy.py").read(), "strategy.py", "exec"), ns)
    if not callable(ns.get("strategy")):
        raise ValueError("strategy.py must define strategy(bars, ex)")
    for i, p in enumerate(combos):
        if time.monotonic() > deadline:
            raise TimeoutError(f"only {i} of {len(combos)} combinations finished in time; narrow the grid or the dates")
        e = copy.deepcopy(ex)
        e["params"] = dict(p)
        rows = []
        for t in list(ns["strategy"](bars.copy(), e) or []):
            pnl = float(t["pnl"])
            if not math.isfinite(pnl):
                raise ValueError(f"combination {i + 1}: a trade has a pnl that is not a finite number")
            rows.append(f"{t['exit_time']},{pnl}")
        text = "\\n".join(rows)
        chars += len(text)
        if chars > 20_000_000:
            raise ValueError("the grid made too many trades to score in one run; narrow the grid or the dates")
        res["trades"].append(text)
except Exception as e:
    res = {"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-1500:]}
open("grid.json", "w").write(json.dumps(res))
print(json.dumps({"ok": res["ok"]}))
`;

/**
 * Idea mode: the same code and settings run several times in one fork, each with some bars cut off or some costs raised.
 * The web app compares the runs, and the engine scores them.
 *
 * A job with "futures" tests for look ahead inside a day too, which cutting at a session start cannot see. It takes that
 * many entries spread over the bars, and for each one turns every later price move upside down and doubles it. Code
 * that uses only the past still makes the same entries up to that bar, so any difference means it read ahead. A change
 * that only shows when the entry bar itself differs after its open is counted apart: the code chose the entry with it.
 * The same is done after as many exits: a trade that was closed by then must keep its exit and its profit.
 */
const JOBS_HARNESS = `import copy, json, math, os, time, traceback
from collections import Counter
from itertools import zip_longest
import pandas as pd

bars = pd.read_csv("bars.csv")
os.remove("bars.csv")  # so the code cannot read later bars from disk
bars["ts"] = pd.to_datetime(bars["ts"], utc=True)
bars["session_date"] = pd.to_datetime(bars["session_date"]).dt.date
ex = json.load(open("execution.json"))
params = json.load(open("params.json"))
jobs = json.load(open("jobs.json"))
ns = {"__name__": "strategy"}
deadline, slow = time.monotonic() + 105, time.monotonic() + 80
res = {"ok": True, "runs": {}}
name = "first"

def at(t):
    t = pd.Timestamp(t)
    return t.tz_localize("UTC") if t.tzinfo is None else t

def run(frame, changes=None):
    e = copy.deepcopy(ex)
    e.update(changes or {})
    e["params"] = dict(params)
    rows = []
    for t in list(ns["strategy"](frame.copy(), e) or []):
        if "entry_time" not in t:
            raise ValueError("every trade needs entry_time, the ts of the bar it was filled on, next to exit_time and pnl")
        pnl = float(t["pnl"])
        if not math.isfinite(pnl):
            raise ValueError("a trade has a pnl that is not a finite number")
        a, b = at(t["entry_time"]), at(t["exit_time"])
        if a > b:
            raise ValueError("a trade has an entry_time after its exit_time")
        rows.append((a, b, pnl))
    return rows

def known(rows, when, closed):
    """What is settled by the end of this bar: every entry up to it, and the exit and profit of trades closed by then."""
    return Counter((a, b, round(pnl, 6)) if closed(b) else (a, None, None) for a, b, pnl in rows if a <= when)

def spread(times, n):
    times = sorted(times)
    return sorted({times[(2 * i + 1) * len(times) // (2 * n)] for i in range(n)}) if times else []

def other_future(when, entry_bar):
    """Every price after this bar turned around and doubled. With entry_bar, also what this bar did after its open."""
    f, later = bars.copy(), bars["ts"] > when
    c = float(bars.loc[bars["ts"] == when, "open"].iloc[0]) if entry_bar else float(bars.loc[~later, "close"].iloc[-1])
    turn = lambda rows, k: c ** 3 / bars.loc[rows, k].astype(float) ** 2
    for k in ("open", "high", "low", "close"):
        f[k] = f[k].astype(float)
    from_here = bars["ts"] >= when if entry_bar else later
    f.loc[later, "open"] = turn(later, "open")
    for k, src in (("high", "low"), ("low", "high"), ("close", "close")):
        f.loc[from_here, k] = turn(from_here, src)
    if "volume" in f:
        f["volume"] = f["volume"].astype(float)
        f.loc[from_here, "volume"] *= 2
    return f

def futures(base, n):
    entries = [(t, False) for t in spread({a for a, _, _ in base}, n)]
    exits = [(t, True) for t in spread({b for _, b, _ in base}, n)]
    # One of each in turn, so a slow strategy that runs out of time has still been tested on both.
    picks = [p for pair in zip_longest(entries, exits) for p in pair if p]
    stamps = set(bars["ts"])
    out = {"probes": 0, "changed": 0, "compared": 0, "entry_bar": 0, "first": None}
    for t, leaving in picks:
        if not leaving and t not in stamps:
            raise ValueError("entry_time must be the ts of the bar the trade was filled on")
        # An exit_time inside a bar belongs to that bar.
        when = t if t in stamps else bars.loc[bars["ts"] <= t, "ts"].iloc[-1]
        closed = (lambda b: b <= t) if leaving else (lambda b: b < when)
        a = known(base, when, closed)

        def gap(entry_bar):
            b = known(run(other_future(when, entry_bar)), when, closed)
            return sum(((a - b) + (b - a)).values())

        if time.monotonic() > slow:
            break
        try:
            # The first run also changes the entry bar after its open, so no difference clears both.
            # An exit may use its own bar, so there only the later bars change.
            whole = gap(not leaving)
            later = whole if leaving else gap(False) if whole else 0
        except Exception:
            continue  # prices this odd can break honest code, which says nothing about look ahead
        out["probes"] += 1
        out["compared"] += sum(a.values())
        out["changed"] += later
        out["entry_bar"] += whole if not later else 0
        if whole and out["first"] is None:
            out["first"] = when.isoformat()
    return out

try:
    exec(compile(open("strategy.py").read(), "strategy.py", "exec"), ns)
    if not callable(ns.get("strategy")):
        raise ValueError("strategy.py must define strategy(bars, ex)")
    for job in jobs:
        name = job["name"]
        if time.monotonic() > deadline:
            raise TimeoutError("the code is too slow for this many bars; use numpy arrays instead of row by row pandas, or fewer bars")
        frame = bars[bars["session_date"] < pd.Timestamp(job["cut"]).date()] if job.get("cut") else bars
        rows = run(frame, job.get("execution"))
        res["runs"][name] = {"trades": [[b.isoformat(), pnl] for _, b, pnl in rows], "entries": [a.isoformat() for a, _, _ in rows], "last_ts": frame["ts"].iloc[-1].isoformat() if len(frame) else None}
        if job.get("futures"):
            res["runs"][name]["futures"] = futures(rows, int(job["futures"]))
except Exception as e:
    res = {"ok": False, "error": f"{type(e).__name__}: {e} (in the {name} run)", "trace": traceback.format_exc()[-1500:]}
open("jobs_out.json", "w").write(json.dumps(res))
`;

export type CodeRun = { tradesCsv: string; trades: number; stdout: string };
export type CodeCheckRun =
  | { ok: true; full: [string, number][]; cuts: { cut: string; last_ts: string | null; trades: [string, number][]; error?: string }[]; stdout: string }
  | { ok: false; error: string; trace: string; stdout: string };

async function withFork<T>(fn: (sb: Sandbox) => Promise<T>): Promise<T> {
  let sb: Sandbox;
  try {
    await baseSandbox();
    sb = await Sandbox.fork({ sourceSandbox: BASE, persistent: false, networkPolicy: "deny-all", timeout: 5 * 60_000 });
  } catch (e) {
    console.error("sandbox start failed", e);
    throw new Error(
      e instanceof Error && e.message.startsWith("Could not prepare")
        ? e.message
        : "The Python sandbox could not start. It runs only on Vercel, where the project has Vercel Sandbox; it may also have reached its free monthly allowance.",
    );
  }
  try {
    return await fn(sb);
  } finally {
    await sb.delete().catch(() => null);
  }
}

export async function runPythonStrategy(code: string, barsCsv: string, execution: Record<string, unknown>): Promise<CodeRun> {
  return withFork((sb) => runIn(sb, code, barsCsv, execution));
}

/** Smoke run plus look ahead truncation runs. A crash is returned, not thrown, so the check can report it. */
export async function runPythonCheck(code: string, barsCsv: string, execution: Record<string, unknown>, cuts: string[], params: Record<string, unknown> = {}): Promise<CodeCheckRun> {
  return withFork(async (sb) => {
    await sb.writeFiles([
      { path: `${DIR}/params.json`, content: Buffer.from(JSON.stringify(params)) },
      { path: `${DIR}/bars.csv`, content: Buffer.from(barsCsv) },
      { path: `${DIR}/execution.json`, content: Buffer.from(JSON.stringify(execution)) },
      { path: `${DIR}/cuts.json`, content: Buffer.from(JSON.stringify(cuts)) },
      { path: `${DIR}/strategy.py`, content: Buffer.from(code) },
      { path: `${DIR}/check.py`, content: Buffer.from(CHECK_HARNESS) },
    ]);
    const run = await sb.runCommand({ cmd: `${DIR}/venv/bin/python`, args: ["check.py"], cwd: DIR, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) }).catch((e) => {
      throw new Error(e instanceof Error && e.name === "TimeoutError" ? "The check ran longer than 2 minutes and was stopped. Narrow the dates or use fewer cuts." : "The sandbox could not run the code.");
    });
    const stdout = (await run.stdout()).trim().slice(0, 2000);
    const buf = await sb.readFileToBuffer({ path: `${DIR}/check.json` });
    if (!buf) return { ok: false, error: `The code crashed before it could be checked: ${(await run.stderr()).slice(-800) || stdout.slice(-800)}`, trace: "", stdout };
    if (buf.length > MAX_TRADES_BYTES * (cuts.length + 1)) throw new Error("The code produced too many trades.");
    const res = JSON.parse(buf.toString("utf8"));
    return res.ok ? { ok: true, full: res.full, cuts: res.cuts, stdout } : { ok: false, error: res.error, trace: res.trace ?? "", stdout };
  });
}

async function runIn(sb: Sandbox, code: string, barsCsv: string, execution: Record<string, unknown>): Promise<CodeRun> {
  await sb.writeFiles([
    { path: `${DIR}/bars.csv`, content: Buffer.from(barsCsv) },
    { path: `${DIR}/execution.json`, content: Buffer.from(JSON.stringify(execution)) },
    { path: `${DIR}/strategy.py`, content: Buffer.from(code) },
    { path: `${DIR}/harness.py`, content: Buffer.from(HARNESS) },
  ]);
  const run = await sb.runCommand({ cmd: `${DIR}/venv/bin/python`, args: ["harness.py"], cwd: DIR, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) }).catch((e) => {
    throw new Error(e instanceof Error && e.name === "TimeoutError" ? "The code ran longer than 2 minutes and was stopped." : "The sandbox could not run the code.");
  });
  const stdout = (await run.stdout()).trim();
  const last = stdout.split("\n").at(-1) ?? "";
  let status: { ok?: boolean; error?: string; trace?: string; trades?: number } = {};
  try {
    status = JSON.parse(last);
  } catch {
    throw new Error(`The code crashed: ${(await run.stderr()).slice(-800) || stdout.slice(-800)}`);
  }
  if (!status.ok) throw new Error(`The code failed: ${status.error}\n${status.trace ?? ""}`);
  const buf = await sb.readFileToBuffer({ path: `${DIR}/trades.csv` });
  if (!buf) throw new Error("The code produced no trades file.");
  if (buf.length > MAX_TRADES_BYTES) throw new Error("The code produced too many trades.");
  return { tradesCsv: buf.toString("utf8"), trades: status.trades ?? 0, stdout: stdout.slice(0, 2000) };
}

export type CodeGridRun = { ok: true; tradesCsv: string[]; total: number; stdout: string } | { ok: false; error: string; trace: string };

/** One trade list per combination, all in one fork. A crash or a grid too big for the time limit is returned, not thrown. */
export async function runPythonGrid(code: string, barsCsv: string, execution: Record<string, unknown>, combos: Record<string, unknown>[]): Promise<CodeGridRun> {
  return withFork(async (sb) => {
    await sb.writeFiles([
      { path: `${DIR}/bars.csv`, content: Buffer.from(barsCsv) },
      { path: `${DIR}/execution.json`, content: Buffer.from(JSON.stringify(execution)) },
      { path: `${DIR}/combos.json`, content: Buffer.from(JSON.stringify(combos)) },
      { path: `${DIR}/strategy.py`, content: Buffer.from(code) },
      { path: `${DIR}/grid.py`, content: Buffer.from(GRID_HARNESS) },
    ]);
    const run = await sb.runCommand({ cmd: `${DIR}/venv/bin/python`, args: ["grid.py"], cwd: DIR, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) }).catch((e) => {
      throw new Error(e instanceof Error && e.name === "TimeoutError" ? "The grid ran longer than 2 minutes and was stopped. Narrow the grid or the dates." : "The sandbox could not run the code.");
    });
    const buf = await sb.readFileToBuffer({ path: `${DIR}/grid.json` });
    if (!buf) return { ok: false, error: `The code crashed: ${(await run.stderr()).slice(-800)}`, trace: "" };
    const res = JSON.parse(buf.toString("utf8"));
    return res.ok ? { ok: true, tradesCsv: res.trades, total: res.total, stdout: (await run.stdout()).trim().slice(0, 2000) } : { ok: false, error: res.error, trace: res.trace ?? "" };
  });
}

export type CodeJob = { name: string; cut?: string; execution?: Record<string, unknown>; futures?: number };
export type FutureTest = { probes: number; changed: number; compared: number; /** Picked with the entry bar's own high, low, close or volume. */ entry_bar: number; first: string | null };
export type CodeJobsRun = { ok: true; runs: Record<string, { trades: [string, number][]; entries: string[]; last_ts: string | null; futures?: FutureTest }> } | { ok: false; error: string; trace: string };

/** Several runs of one version in one fork. A crash is returned, not thrown, so the model can fix its code. */
export async function runPythonJobs(code: string, barsCsv: string, execution: Record<string, unknown>, params: Record<string, unknown>, jobs: CodeJob[]): Promise<CodeJobsRun> {
  return withFork(async (sb) => {
    await sb.writeFiles([
      { path: `${DIR}/bars.csv`, content: Buffer.from(barsCsv) },
      { path: `${DIR}/execution.json`, content: Buffer.from(JSON.stringify(execution)) },
      { path: `${DIR}/params.json`, content: Buffer.from(JSON.stringify(params)) },
      { path: `${DIR}/jobs.json`, content: Buffer.from(JSON.stringify(jobs)) },
      { path: `${DIR}/strategy.py`, content: Buffer.from(code) },
      { path: `${DIR}/jobs.py`, content: Buffer.from(JOBS_HARNESS) },
    ]);
    const run = await sb.runCommand({ cmd: `${DIR}/venv/bin/python`, args: ["jobs.py"], cwd: DIR, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) }).catch((e) => {
      throw new Error(e instanceof Error && e.name === "TimeoutError" ? "The code ran longer than 2 minutes and was stopped. Use numpy arrays instead of row by row pandas, or longer bars." : "The sandbox could not run the code.");
    });
    const buf = await sb.readFileToBuffer({ path: `${DIR}/jobs_out.json` });
    if (!buf) return { ok: false, error: `The code crashed: ${(await run.stderr()).slice(-800)}`, trace: "" };
    if (buf.length > MAX_TRADES_BYTES * jobs.length) throw new Error("The code produced too many trades.");
    return JSON.parse(buf.toString("utf8")) as CodeJobsRun;
  });
}

/**
 * A market condition: condition(bars) says yes or no for every bar, using only that bar and the ones before it.
 * The last part is tested by cutting the data off right after bars and asking again: an answer that changes read ahead.
 */
const CONDITION_HARNESS = `import json, os, time, traceback
import numpy as np
import pandas as pd

bars = pd.read_csv("bars.csv")
bars["ts"] = pd.to_datetime(bars["ts"], utc=True)
bars["session_date"] = pd.to_datetime(bars["session_date"]).dt.date
os.remove("bars.csv")  # so the code cannot read later bars from disk and pass the look ahead test
ns = {"__name__": "condition"}
deadline = time.monotonic() + 100

def flags(frame):
    a = np.asarray(ns["condition"](frame.copy()))
    if a.shape != (len(frame),):
        raise ValueError("condition(bars) must return one True or False for every bar")
    if a.dtype != bool:
        b = pd.Series(a).fillna(0)
        if not b.isin([0, 1]).all():
            raise ValueError("condition(bars) must return True or False, not prices or scores")
        a = b.to_numpy().astype(bool)
    return a

def moved(k, price, volume):
    """The same bars with everything after bar k changed. Cutting the data off misses a peek where "no next bar" reads
    as the same answer; a next bar that is far higher, then far lower, does not."""
    f = bars.copy()
    for col, by in (("open", price), ("high", price), ("low", price), ("close", price), ("volume", volume)):
        if col in f:
            v = f[col].to_numpy(dtype=float, copy=True)
            v[k + 1:] *= by
            f[col] = v
    return f

try:
    exec(compile(open("strategy.py").read(), "strategy.py", "exec"), ns)
    if not callable(ns.get("condition")):
        raise ValueError("the code must define condition(bars)")
    full = flags(bars)
    hit = np.flatnonzero(full)
    rng = np.random.default_rng(0)
    cuts = set(rng.integers(len(bars) // 4, len(bars), 10).tolist())
    if len(hit):
        cuts |= set(hit[np.linspace(0, len(hit) - 1, min(20, len(hit))).astype(int)].tolist())
    cuts, probes, res = rng.permutation(sorted(cuts)).tolist(), 0, None
    for k in cuts:
        if time.monotonic() > deadline:
            break
        for other in (lambda: bars.iloc[:k + 1], lambda: moved(k, 1.25, 10.0), lambda: moved(k, 0.8, 0.1)):
            bad = np.flatnonzero(flags(other())[:k + 1] != full[:k + 1])
            if len(bad):
                res = {"ok": False, "trace": "", "error": f"the condition looks ahead: when the bars after {bars['ts'].iloc[k]} are removed or changed, its answer at {bars['ts'].iloc[bad[0]]} changes. Use only the bar being judged and the ones before it"}
                break
        if res:
            break
        probes += 1
    if res is None and probes < min(5, len(cuts)):
        raise TimeoutError("the code is too slow to be tested for look ahead; use numpy or vectorised pandas")
    res = res or {"ok": True, "probes": probes, "events": [t.isoformat() for t in bars["ts"].iloc[hit]]}
except Exception as e:
    res = {"ok": False, "error": f"{type(e).__name__}: {e}", "trace": traceback.format_exc()[-1500:]}
open("events.json", "w").write(json.dumps(res))
`;

export type ConditionRun = { ok: true; events: string[]; probes: number } | { ok: false; error: string; trace: string };

export async function runPythonCondition(code: string, barsCsv: string): Promise<ConditionRun> {
  return withFork(async (sb) => {
    await sb.writeFiles([
      { path: `${DIR}/bars.csv`, content: Buffer.from(barsCsv) },
      { path: `${DIR}/strategy.py`, content: Buffer.from(code) },
      { path: `${DIR}/condition.py`, content: Buffer.from(CONDITION_HARNESS) },
    ]);
    const run = await sb.runCommand({ cmd: `${DIR}/venv/bin/python`, args: ["condition.py"], cwd: DIR, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) }).catch((e) => {
      throw new Error(e instanceof Error && e.name === "TimeoutError" ? "The code ran longer than 2 minutes and was stopped. Use numpy arrays instead of row by row pandas, or longer bars." : "The sandbox could not run the code.");
    });
    const buf = await sb.readFileToBuffer({ path: `${DIR}/events.json` });
    if (!buf) return { ok: false, error: `The code crashed: ${(await run.stderr()).slice(-800)}`, trace: "" };
    if (buf.length > MAX_TRADES_BYTES * 2) return { ok: false, error: "The condition is true on too many bars to study. Make it narrower or use longer bars.", trace: "" };
    return JSON.parse(buf.toString("utf8")) as ConditionRun;
  });
}
