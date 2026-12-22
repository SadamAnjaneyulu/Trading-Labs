import "server-only";
import { AwsClient } from "aws4fetch";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Direct browser uploads to the market data bucket.
 *
 * Serverless hosts cap request bodies (4.5 MB on Vercel), so large CSVs never pass through this app:
 * the server signs a short lived PUT URL for one object under inbox/<user>/, the browser uploads the
 * file straight to the bucket, and the engine then ingests that object and deletes it.
 *
 * Same settings as the engine: LAKE_ROOT=s3://bucket/prefix, S3_ENDPOINT, S3_REGION,
 * S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.
 */

export const UPLOAD_URL_SECONDS = 600;
export const MAX_UPLOAD_BYTES = 100_000_000; // the engine parses and merges it inside a 2 GB function
const MAX_GROWW_CSV_BYTES = 3_000_000;
const MAX_GROWW_GZIP_BYTES = MAX_GROWW_CSV_BYTES + 64_000;

type Bucket = { endpoint: string; bucket: string; prefix: string; region: string; key: string; secret: string };

function bucketConfig(): Bucket | null {
  const root = process.env.LAKE_ROOT ?? "";
  if (!root.startsWith("s3://")) return null;
  const [bucket, ...rest] = root.slice(5).split("/");
  const endpoint = (process.env.S3_ENDPOINT ?? "").replace(/\/+$/, "");
  const key = process.env.S3_ACCESS_KEY_ID ?? "";
  const secret = process.env.S3_SECRET_ACCESS_KEY ?? "";
  // https only, except a local test server on this machine.
  const okScheme = endpoint.startsWith("https://") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(endpoint);
  if (!bucket || !okScheme || !key || !secret) return null;
  // Hugging Face and AWS sign with a real region; only R2 accepts "auto".
  const region = process.env.S3_REGION || (endpoint.includes("r2.cloudflarestorage.com") ? "auto" : "");
  if (!region) return null;
  return { endpoint, bucket, prefix: rest.filter(Boolean).join("/"), region, key, secret };
}

/** True when market data lives in a bucket, so uploads go straight from the browser to it. */
export function directUploads(): boolean {
  return bucketConfig() !== null;
}

function objectUrl(b: Bucket, key: string): URL {
  return new URL(`${b.endpoint}/${[b.bucket, b.prefix, key].filter(Boolean).join("/")}`);
}

function growwKey(owner: string, id: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(owner) || !/^[A-Za-z0-9_-]{1,64}$/.test(id))
    throw new Error("Invalid Groww archive identifier");
  return `recordings/groww/${owner}/${id}.csv.gz`;
}

/** Store a bounded CSV archive as gzip in the private market data bucket. */
export async function putGrowwArchive(owner: string, id: string, csv: string): Promise<void> {
  const key = growwKey(owner, id);
  const b = bucketConfig();
  if (!b) throw new Error("Market data storage is unavailable");
  const input = Buffer.from(csv, "utf8");
  if (input.byteLength > MAX_GROWW_CSV_BYTES) throw new Error("Groww archive exceeds 3 MB");
  const body = gzipSync(input);
  const client = new AwsClient({ accessKeyId: b.key, secretAccessKey: b.secret, service: "s3", region: b.region });
  try {
    const response = await client.fetch(objectUrl(b, key).toString(), {
      method: "PUT", body, redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/gzip", "x-amz-content-sha256": createHash("sha256").update(body).digest("hex") },
    });
    if (!response.ok) throw new Error("put failed");
  } catch {
    throw new Error("Could not store Groww archive");
  }
}

/** Hugging Face serves downloads from its CDN. The link is signed already, so our credentials are not sent. */
function fromCdn(location: string | null, signal: AbortSignal): Promise<Response> {
  const url = new URL(location ?? "");
  if (url.protocol !== "https:" || !url.hostname.endsWith(".hf.co")) throw new Error("unexpected redirect");
  return fetch(url.toString(), { redirect: "error", signal });
}

/** Read and safely decompress a bounded CSV archive from the private bucket. */
export async function getGrowwArchive(owner: string, id: string): Promise<string> {
  const key = growwKey(owner, id);
  const b = bucketConfig();
  if (!b) throw new Error("Market data storage is unavailable");
  const client = new AwsClient({ accessKeyId: b.key, secretAccessKey: b.secret, service: "s3", region: b.region });
  try {
    const signal = AbortSignal.timeout(10_000);
    let response = await client.fetch(objectUrl(b, key).toString(), { method: "GET", redirect: "manual", signal });
    if (response.status === 302) response = await fromCdn(response.headers.get("location"), signal);
    if (!response.ok) throw new Error("get failed");
    const length = Number(response.headers.get("content-length"));
    if (Number.isFinite(length) && length > MAX_GROWW_GZIP_BYTES) throw new Error("archive too large");
    if (!response.body) throw new Error("empty archive");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_GROWW_GZIP_BYTES) { await reader.cancel(); throw new Error("archive too large"); }
      chunks.push(value);
    }
    const compressed = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));
    return gunzipSync(compressed, { maxOutputLength: MAX_GROWW_CSV_BYTES }).toString("utf8");
  } catch {
    throw new Error("Could not read Groww archive");
  }
}

/** Remove an upload that will not be ingested (the engine removes the ones it reads). */
export async function deleteInboxObject(key: string): Promise<void> {
  const b = bucketConfig();
  if (!b || !/^inbox\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.csv$/.test(key)) return;
  const client = new AwsClient({ accessKeyId: b.key, secretAccessKey: b.secret, service: "s3", region: b.region });
  await client.fetch(objectUrl(b, key).toString(), { method: "DELETE", signal: AbortSignal.timeout(10_000) }).catch(() => null);
}

/** A presigned PUT for inbox/<owner>/<id>.csv. The returned key is relative to the lake root. */
export async function presignInboxUpload(owner: string, id: string): Promise<{ url: string; key: string; contentType: string }> {
  const b = bucketConfig();
  if (!b) throw new Error("Market data storage is not a bucket");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(owner) || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("bad upload key");
  const key = `inbox/${owner}/${id}.csv`;
  const url = objectUrl(b, key);
  url.searchParams.set("X-Amz-Expires", String(UPLOAD_URL_SECONDS));
  const contentType = "text/csv";
  const client = new AwsClient({ accessKeyId: b.key, secretAccessKey: b.secret, service: "s3", region: b.region });
  const signed = await client.sign(new Request(url, { method: "PUT", headers: { "content-type": contentType } }), {
    aws: { signQuery: true, allHeaders: true },
  });
  return { url: signed.url, key, contentType };
}
