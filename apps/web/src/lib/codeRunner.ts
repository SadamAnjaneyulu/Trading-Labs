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

const HARNESS = `import json, math, sys, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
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
const CHECK_HARNESS = `import json, math, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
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
const GRID_HARNESS = `import copy, json, math, time, traceback
import pandas as pd

bars = pd.read_csv("bars.csv")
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
