import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchBulk } from "../bulk";

vi.mock("server-only", () => ({}));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the GitHub settings for bulk runs", () => {
  it("reads a pasted link or stray spaces as the repository", async () => {
    const fetcher = vi.fn(async (_url: string) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    vi.stubEnv("GITHUB_ACTIONS_TOKEN", " t\n");
    for (const repo of ["Owner/Name", " Owner/Name\n", "https://github.com/Owner/Name", "github.com/Owner/Name.git/"]) {
      vi.stubEnv("GITHUB_REPO", repo);
      await dispatchBulk("r", {});
      expect(fetcher.mock.calls.at(-1)![0]).toBe("https://api.github.com/repos/Owner/Name/actions/workflows/bulk-backtest.yml/dispatches");
    }
  });

  it("says which setting is wrong without showing it", async () => {
    vi.stubEnv("GITHUB_ACTIONS_TOKEN", "");
    vi.stubEnv("GITHUB_REPO", "just-a-name");
    await expect(dispatchBulk("r", {})).rejects.toThrow(/TOKEN is empty or not set, and GITHUB_REPO is not in the form owner\/name/);
    vi.stubEnv("GITHUB_ACTIONS_TOKEN", "secret-value");
    await expect(dispatchBulk("r", {})).rejects.not.toThrow(/secret-value|just-a-name|TOKEN is empty/);
  });
});
