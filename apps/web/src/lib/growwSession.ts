import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for secrets a user saves. The key is derived per owner from a server secret, so a row copied to
 * another owner will not open. `override` names an optional dedicated secret; AUTH_SECRET is the default.
 */
export function sealer(info: string, override: string) {
  const secret = () => process.env[override] || process.env.AUTH_SECRET;
  function key(owner: string) {
    const s = secret();
    if (!s) throw Error("Missing server secret");
    return Buffer.from(hkdfSync("sha256",s,owner,info,32));
  }
  return {
    ready: () => !!secret(),
    seal(owner: string, value: unknown) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm",key(owner),iv);
      cipher.setAAD(Buffer.from(owner));
      const body = Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
      return Buffer.concat([iv,cipher.getAuthTag(),body]).toString("base64url");
    },
    unseal<T>(owner: string, encrypted: string): T {
      const data = Buffer.from(encrypted,"base64url");
      const decipher = createDecipheriv("aes-256-gcm",key(owner),data.subarray(0,12));
      decipher.setAAD(Buffer.from(owner));
      decipher.setAuthTag(data.subarray(12,28));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString("utf8"));
    },
  };
}

export const { ready: secureGroww, seal, unseal } = sealer("trading-labs/groww/v1","GROWW_ENCRYPTION_KEY");

// Indian equity and derivatives continuous trading hours. India has no DST.
export function nextSession(now: Date) {
  const d = new Date(now);
  if (d.getUTCHours() >= 10) d.setUTCDate(d.getUTCDate()+1);
  d.setUTCHours(3,45,0,0);
  while ([0,6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate()+1);
  return d > now ? d : now;
}
export const indiaDate = (d: Date) => new Date(d.getTime()+330*60000).toISOString().slice(0,10);
