import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export function secureGroww() {
  return !!(process.env.GROWW_ENCRYPTION_KEY || process.env.AUTH_SECRET);
}

function key(owner: string) {
  const secret = process.env.GROWW_ENCRYPTION_KEY || process.env.AUTH_SECRET;
  if (!secret) throw Error("Missing server secret");
  return Buffer.from(hkdfSync("sha256",secret,owner,"trading-labs/groww/v1",32));
}

export function seal(owner: string, value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm",key(owner),iv);
  cipher.setAAD(Buffer.from(owner));
  const body = Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString("base64url");
}

export function unseal<T>(owner: string, encrypted: string): T {
  const data = Buffer.from(encrypted,"base64url");
  const decipher = createDecipheriv("aes-256-gcm",key(owner),data.subarray(0,12));
  decipher.setAAD(Buffer.from(owner));
  decipher.setAuthTag(data.subarray(12,28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString("utf8"));
}

// Indian equity and derivatives continuous trading hours. India has no DST.
export function nextSession(now: Date) {
  const d = new Date(now);
  if (d.getUTCHours() >= 10) d.setUTCDate(d.getUTCDate()+1);
  d.setUTCHours(3,45,0,0);
  while ([0,6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate()+1);
  return d > now ? d : now;
}
export const indiaDate = (d: Date) => new Date(d.getTime()+330*60000).toISOString().slice(0,10);
