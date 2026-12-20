import "server-only";

/**
 * Starts and checks bulk backtest runs on GitHub Actions (.github/workflows/bulk-backtest.yml).
 * Needs GITHUB_ACTIONS_TOKEN (a fine grained token with Actions read and write on the repository)
 * and GITHUB_REPO (owner/name) on the web project.
 */

const WORKFLOW = "bulk-backtest.yml";

export class BulkSetupError extends Error {}

function cfg() {
  const token = process.env.GITHUB_ACTIONS_TOKEN ?? "";
  const repo = process.env.GITHUB_REPO ?? "";
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))
    throw new BulkSetupError("Bulk runs need GITHUB_ACTIONS_TOKEN and GITHUB_REPO on the web project (see docs/BULK.md).");
  return { token, repo };
}

async function gh(path: string, init?: RequestInit): Promise<Response> {
  const { token, repo } = cfg();
  return fetch(`https://api.github.com/repos/${repo}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(init?.headers ?? {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
}

export async function dispatchBulk(runId: string, spec: unknown): Promise<void> {
  const body = JSON.stringify({ ref: "main", inputs: { run_id: runId, spec: JSON.stringify(spec) } });
  if (body.length > 60_000) throw new BulkSetupError("The job spec is too large for one run; split it.");
  const res = await gh(`/actions/workflows/${WORKFLOW}/dispatches`, { method: "POST", body, headers: { "content-type": "application/json" } });
  if (res.status !== 204) throw new BulkSetupError(`GitHub refused to start the run (HTTP ${res.status}). Check the token's Actions permission.`);
}

export type BulkRunState = { status: string; conclusion: string | null; url: string | null; minutes?: number };

/** The newest workflow run whose title carries this run id. */
export async function bulkRunState(runId: string): Promise<BulkRunState | null> {
  const res = await gh(`/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=50`);
  if (!res.ok) return null;
  const j = (await res.json()) as { workflow_runs: { display_title: string; status: string; conclusion: string | null; html_url: string; run_started_at?: string; updated_at?: string }[] };
  const r = j.workflow_runs.find((w) => w.display_title === `Bulk backtest ${runId}`);
  if (!r) return null;
  const minutes = r.run_started_at && r.updated_at ? (Date.parse(r.updated_at) - Date.parse(r.run_started_at)) / 60_000 : undefined;
  return { status: r.status, conclusion: r.conclusion, url: r.html_url, minutes };
}

/** Combinations a template grid expands to: the product of its list lengths. */
export function gridSize(params: Record<string, unknown>): number {
  return Object.values(params).reduce<number>((n, v) => n * (Array.isArray(v) ? Math.max(1, v.length) : 1), 1);
}
