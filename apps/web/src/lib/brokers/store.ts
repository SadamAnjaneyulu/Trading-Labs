import "server-only";
import { db } from "@/lib/db";
import { openFor, sealFor } from "./vault";
import type { BrokerId, BrokerStatus, Keys, Session } from "./types";

export type Connection = {
  keys: Keys; session: Session | null; endsAt: Date | null; account: string; masked: string;
  checkedAt: Date | null; problem: string;
  /** The sealed keys as stored, so a renewal cannot overwrite keys saved while it was running. */
  stamp: string;
};

/** Brokers whose login the site can renew with nothing but what is saved. */
export const renewsItself = (broker: BrokerId, keys: Keys) => broker === "dhan" || (broker === "groww" && !!keys.key && !!keys.secret && !!keys.totp);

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
      checkedAt: row.checkedAt ?? null,
      problem: row.problem ?? "",
      stamp: row.keys,
    };
  } catch {
    return null; // the server secret changed: the user saves their keys again
  }
}

/** Saving keys ends any earlier login, which belonged to the old ones. */
export async function saveKeys(userId: string, broker: BrokerId, keys: Keys, masked: string) {
  const data = { keys: sealFor(userId, broker, keys), masked, session: null, sessionEnds: null, account: "", checkedAt: null, triedAt: null, problem: "" };
  await db.brokerConnection.upsert({ where: { userId_broker: { userId, broker } }, create: { userId, broker, ...data }, update: data });
}

/** Writes only to a row that still exists, so a disconnect in another tab wins. */
export async function saveSession(userId: string, broker: BrokerId, session: Session, endsAt: Date, account: string, stamp?: string) {
  await db.brokerConnection.updateMany({
    where: { userId, broker, ...(stamp ? { keys: stamp } : {}) },
    data: { session: sealFor(userId, broker, session), sessionEnds: endsAt, account, checkedAt: new Date(), problem: "" },
  });
}

/** True for one caller only per `gap`, so a login is never renewed twice at once or hammered after a refusal. */
export async function claimRenewal(userId: string, broker: BrokerId, gapMs: number, now = new Date()) {
  const { count } = await db.brokerConnection.updateMany({
    where: { userId, broker, OR: [{ triedAt: null }, { triedAt: { lte: new Date(now.getTime() - gapMs) } }] },
    data: { triedAt: now },
  });
  return count > 0;
}

export async function saveProblem(userId: string, broker: BrokerId, problem: string) {
  await db.brokerConnection.updateMany({ where: { userId, broker }, data: { problem: problem.slice(0, 300) } });
}

export async function markChecked(userId: string, broker: BrokerId) {
  await db.brokerConnection.updateMany({ where: { userId, broker }, data: { checkedAt: new Date(), problem: "" } });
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
      renews: !!c && renewsItself(id, c.keys), checkedAt: c?.checkedAt?.toISOString() ?? null, problem: c?.problem ?? "",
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
