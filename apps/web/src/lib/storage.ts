import "server-only";
import { AwsClient } from "aws4fetch";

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
  // B2 and AWS sign with a real region; only R2 accepts "auto".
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
