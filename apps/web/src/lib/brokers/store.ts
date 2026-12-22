import "server-only";
import { db } from "@/lib/db";
import { openFor, sealFor } from "./vault";
import type { BrokerId, BrokerStatus, Keys, Session } from "./types";

export type Connection = { keys: Keys; session: Session | null; endsAt: Date | null; account: string; masked: string };

/** One user's connection, decrypted. A login that has ended is left out. Null when nothing usable is saved. */
export async function readConnection(userId: string, broker: BrokerId, now = new Date()): Promise<Connection | null> {
  const row = await db.brokerConnection.findUnique({ where: { userId_broker: { userId, broker } } });
  if (!row) return null;
  try {
    const live = row.session && row.sessionEnds && row.sessionEnds > now;
    return {
      keys: openFor<Keys>(userId, broker, row.keys),
      session: live ? openFor<Session>(userId, broker, row.session!) : null,
      endsAt: live ? row.sessionEnds : null,
      account: row.account,
      masked: row.masked,
    };
  } catch {
    return null; // the server secret changed: the user saves their keys again
  }
}

/** Saving keys ends any earlier login, which belonged to the old ones. */
export async function saveKeys(userId: string, broker: BrokerId, keys: Keys, masked: string) {
  const data = { keys: sealFor(userId, broker, keys), masked, session: null, sessionEnds: null, account: "" };
  await db.brokerConnection.upsert({ where: { userId_broker: { userId, broker } }, create: { userId, broker, ...data }, update: data });
}

/** Writes only to a row that still exists, so a disconnect in another tab wins. */
export async function saveSession(userId: string, broker: BrokerId, session: Session, endsAt: Date, account: string) {
  await db.brokerConnection.updateMany({
    where: { userId, broker },
    data: { session: sealFor(userId, broker, session), sessionEnds: endsAt, account },
  });
}

export async function endSession(userId: string, broker: BrokerId) {
  await db.brokerConnection.updateMany({ where: { userId, broker }, data: { session: null, sessionEnds: null } });
}

export async function removeConnection(userId: string, broker: BrokerId) {
  await db.brokerConnection.deleteMany({ where: { userId, broker } });
}

export async function statuses(userId: string, ids: readonly BrokerId[], now = new Date()): Promise<BrokerStatus[]> {
  return Promise.all(ids.map(async (id) => {
    const c = await readConnection(userId, id, now);
    return {
      id, saved: !!c, masked: c?.masked ?? "", account: c?.account ?? "",
      loggedInUntil: c?.endsAt?.toISOString() ?? null, hasSecret: !!c?.keys.secret,
    };
  }));
}

/**
 * What the live market page needs to hold an ICICI Breeze stream for this user, from today's login on the
 * Brokers page. Null when they have not logged in today.
 */
export async function breezeLive(userId: string): Promise<{ appKey: string; apiSession: string; sessionToken: string; endsAt: Date } | null> {
  const c = await readConnection(userId, "icici");
  if (!c?.keys.key || !c.session?.apiSession || !c.endsAt) return null;
  return { appKey: c.keys.key, apiSession: c.session.apiSession, sessionToken: c.session.token, endsAt: c.endsAt };
}
