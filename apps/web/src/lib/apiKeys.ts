import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { isAdminEmail } from "@/lib/admin";

/**
 * Personal API keys for the REST API and the MCP server. A key is "tl_" plus 32 random URL safe
 * characters (192 bits). Only its SHA-256 is stored, so a database leak does not leak working keys;
 * the key is shown once when it is made. A key works only while its owner is a desk admin.
 */

export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

export function newKey(): { key: string; prefix: string; hash: string } {
  const key = `tl_${randomBytes(24).toString("base64url")}`;
  return { key, prefix: key.slice(0, 10), hash: hashKey(key) };
}

/** The key from "Authorization: Bearer <key>" or "x-api-key: <key>". */
export function keyFromRequest(req: Request): string | null {
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  const k = m?.[1] ?? req.headers.get("x-api-key")?.trim() ?? "";
  return /^tl_[A-Za-z0-9_-]{20,64}$/.test(k) ? k : null;
}

export type KeyAuth = { ok: true; userId: string; keyName: string } | { ok: false; status: 401 | 403; error: string };

export async function authenticate(req: Request): Promise<KeyAuth> {
  const key = keyFromRequest(req);
  if (!key) return { ok: false, status: 401, error: "Send your Trading Labs API key as Authorization: Bearer tl_..." };
  const row = await db.apiKey.findUnique({ where: { hash: hashKey(key) }, select: { id: true, name: true, userId: true, revokedAt: true, lastUsedAt: true, user: { select: { email: true } } } });
  if (!row || row.revokedAt) return { ok: false, status: 401, error: "That API key is not valid or was revoked. Make a new one in Settings." };
  if (!isAdminEmail(row.user.email)) return { ok: false, status: 403, error: "The API is only open to the desk's admins (ADMIN_EMAILS)." };
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 5 * 60_000)
    await db.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => null);
  return { ok: true, userId: row.userId, keyName: row.name };
}
