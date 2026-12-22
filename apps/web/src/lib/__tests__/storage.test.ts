import { afterEach, describe, expect, it, vi } from "vitest";
import { gunzipSync, gzipSync } from "node:zlib";

vi.mock("server-only", () => ({}));
vi.mock("aws4fetch", () => ({ AwsClient: class { fetch(url: RequestInfo | URL, init?: RequestInit) { return globalThis.fetch(url, init); } } }));
import { getGrowwArchive, putGrowwArchive } from "../storage";

const env = {
  LAKE_ROOT: "s3://private-bucket/lake",
  S3_ENDPOINT: "https://someone.s3.hf.co",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY_ID: "test-key",
  S3_SECRET_ACCESS_KEY: "test-secret",
};

describe("Groww archive storage", () => {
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
    await putGrowwArchive("owner-1", "cuid_2", csv);
    expect(putUrl).toContain("/private-bucket/lake/recordings/groww/owner-1/cuid_2.csv.gz");
    expect(putHeaders.get("content-type")).toBe("application/gzip");
    expect(putHeaders.get("x-amz-content-sha256")).toMatch(/^[0-9a-f]{64}$/);
    expect(putHeaders.has("content-encoding")).toBe(false);
    expect(gunzipSync(saved).toString()).toBe(csv);
    expect(await getGrowwArchive("owner-1", "cuid_2")).toBe(csv);
  });

  it("rejects unsafe paths before making a request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(putGrowwArchive("../owner", "id", "csv")).rejects.toThrow("Invalid Groww archive identifier");
    await expect(getGrowwArchive("owner", "id/slash")).rejects.toThrow("Invalid Groww archive identifier");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides server failure details", async () => {
    vi.stubEnv("LAKE_ROOT", env.LAKE_ROOT);
    vi.stubEnv("S3_ENDPOINT", env.S3_ENDPOINT);
    vi.stubEnv("S3_REGION", env.S3_REGION);
    vi.stubEnv("S3_ACCESS_KEY_ID", env.S3_ACCESS_KEY_ID);
    vi.stubEnv("S3_SECRET_ACCESS_KEY", env.S3_SECRET_ACCESS_KEY);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret bucket detail", { status: 500 })));
    await expect(putGrowwArchive("owner", "id", "private csv")).rejects.toThrow("Could not store Groww archive");
    await expect(getGrowwArchive("owner", "id")).rejects.toThrow("Could not read Groww archive");
  });

  // Hugging Face answers a download with a 302 to its CDN; the signature must not travel there.
  it("follows one redirect to the Hugging Face CDN without credentials", async () => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("cdn.hf.co")) {
        expect(new Headers(init?.headers).has("authorization")).toBe(false);
        return new Response(gzipSync("a,b\n"), { status: 200 });
      }
      return new Response(null, { status: 302, headers: { location: "https://us.aws.cdn.hf.co/x?sig=1" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(await getGrowwArchive("owner", "id")).toBe("a,b\n");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("refuses a redirect to any other host or protocol", async () => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    for (const location of ["https://evil.example/x", "http://us.aws.cdn.hf.co/x", "https://hf.co.evil.example/x", "https://evilhf.co/x"]) {
      const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location } }));
      vi.stubGlobal("fetch", fetchMock);
      await expect(getGrowwArchive("owner", "id")).rejects.toThrow("Could not read Groww archive");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });
});
