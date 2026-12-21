import { afterEach, describe, expect, it, vi } from "vitest";
import { gunzipSync } from "node:zlib";

vi.mock("server-only", () => ({}));
vi.mock("aws4fetch", () => ({ AwsClient: class { fetch(url: RequestInfo | URL, init?: RequestInit) { return globalThis.fetch(url, init); } } }));
import { getDhanArchive, putDhanArchive } from "../storage";

const env = {
  LAKE_ROOT: "s3://private-bucket/lake",
  S3_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  S3_REGION: "us-west-004",
  S3_ACCESS_KEY_ID: "test-key",
  S3_SECRET_ACCESS_KEY: "test-secret",
};

describe("Dhan archive storage", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it("stores gzip CSV without content encoding and reads it back", async () => {
    vi.stubEnv("LAKE_ROOT", env.LAKE_ROOT);
    vi.stubEnv("S3_ENDPOINT", env.S3_ENDPOINT);
    vi.stubEnv("S3_REGION", env.S3_REGION);
    vi.stubEnv("S3_ACCESS_KEY_ID", env.S3_ACCESS_KEY_ID);
    vi.stubEnv("S3_SECRET_ACCESS_KEY", env.S3_SECRET_ACCESS_KEY);
    let saved = new Uint8Array();
    let putUrl = "";
    let putHeaders = new Headers();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "PUT") {
        putUrl = url;
        putHeaders = new Headers(init.headers);
        saved = new Uint8Array(await new Response(init.body).arrayBuffer());
        return new Response(null, { status: 200 });
      }
      return new Response(saved, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const csv = "timestamp,open,high\n2025-01-01,1,2\n";
    await putDhanArchive("owner-1", "cuid_2", csv);
    expect(putUrl).toContain("/private-bucket/lake/recordings/dhan/owner-1/cuid_2.csv.gz");
    expect(putHeaders.get("content-type")).toBe("application/gzip");
    expect(putHeaders.get("x-amz-content-sha256")).toMatch(/^[0-9a-f]{64}$/);
    expect(putHeaders.has("content-encoding")).toBe(false);
    expect(gunzipSync(saved).toString()).toBe(csv);
    expect(await getDhanArchive("owner-1", "cuid_2")).toBe(csv);
  });

  it("rejects unsafe paths before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(putDhanArchive("../owner", "id", "csv")).rejects.toThrow("Invalid Dhan archive identifier");
    await expect(getDhanArchive("owner", "id/slash")).rejects.toThrow("Invalid Dhan archive identifier");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides server failure details", async () => {
    vi.stubEnv("LAKE_ROOT", env.LAKE_ROOT);
    vi.stubEnv("S3_ENDPOINT", env.S3_ENDPOINT);
    vi.stubEnv("S3_REGION", env.S3_REGION);
    vi.stubEnv("S3_ACCESS_KEY_ID", env.S3_ACCESS_KEY_ID);
    vi.stubEnv("S3_SECRET_ACCESS_KEY", env.S3_SECRET_ACCESS_KEY);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret bucket detail", { status: 500 })));
    await expect(putDhanArchive("owner", "id", "private csv")).rejects.toThrow("Could not store Dhan archive");
    await expect(getDhanArchive("owner", "id")).rejects.toThrow("Could not read Dhan archive");
  });
});
