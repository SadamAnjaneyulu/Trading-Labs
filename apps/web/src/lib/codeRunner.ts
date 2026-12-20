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

export type CodeRun = { tradesCsv: string; trades: number; stdout: string };

export async function runPythonStrategy(code: string, barsCsv: string, execution: Record<string, unknown>): Promise<CodeRun> {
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
    return await runIn(sb, code, barsCsv, execution);
  } finally {
    await sb.delete().catch(() => null);
  }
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
