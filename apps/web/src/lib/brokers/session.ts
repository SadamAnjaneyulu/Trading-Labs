import "server-only";
import { db } from "@/lib/db";
import { ADAPTERS, type Opened } from "./adapters";
import { BrokerError } from "./http";
import { claimRenewal, readConnection, saveProblem, saveSession, type Connection } from "./store";
import type { BrokerId } from "./types";

/**
 * Keeps logins alive without the user, only in the two ways the brokers themselves offer:
 * Groww mints a new token from the saved key (with a TOTP token, or after the user approved the key that
 * day), and Dhan extends a token that is still running. Zerodha, Upstox and ICICI require the user to log
 * in on their own page every day; their passwords are never asked for or stored here.
 */

/** Groww allows 150 token requests a day; a refused one is not retried sooner than this. */
const RETRY_GAP = 10 * 60_000;
/**
 * A Dhan token lasts 24 hours and is extended once less than this is left. The cron runs every 12 hours, give
 * or take an hour, so there are always at least 11 hours to spare when it comes round.
 */
const EXTEND_WITHIN = 14 * 3600_000;
const AUTOMATIC: BrokerId[] = ["groww", "dhan"];

/**
 * The connection with its login renewed where that is due and possible. `force` asks for a new token even
 * though one looks valid, for when the broker has just refused it.
 */
export async function ensureSession(userId: string, broker: BrokerId, { force = false, now = new Date() } = {}): Promise<Connection | null> {
  const c = await readConnection(userId, broker, now);
  if (!c) return null;

  let renew: (() => Promise<Opened>) | null = null;
  if (broker === "groww" && (force || !c.session) && c.keys.key && c.keys.secret)
    renew = () => ADAPTERS.groww.open(c.keys, {}, now);
  if (broker === "dhan" && !force && c.session && c.endsAt && c.endsAt.getTime() - now.getTime() < EXTEND_WITHIN)
    renew = () => ADAPTERS.dhan.renew!(c.session!, now);
  if (!renew || !(await claimRenewal(userId, broker, force ? 0 : RETRY_GAP, now))) return c;

  try {
    const opened = await renew();
    await saveSession(userId, broker, opened.session, opened.endsAt, opened.account || c.account, c.stamp);
  } catch (e) {
    await saveProblem(userId, broker, e instanceof BrokerError ? e.message : "The login could not be renewed. Try again.");
  }
  return readConnection(userId, broker, now);
}

/** Renews whatever is due for one user, before their statuses are shown. A failure never breaks the page. */
export async function renewFor(userId: string) {
  await Promise.all(AUTOMATIC.map((broker) => ensureSession(userId, broker).catch(() => null)));
}

/**
 * Extends the Dhan logins of every user that are due, for the scheduled job. Groww is left to the page that
 * needs it, so the job never asks Groww for a token nobody is waiting for. Returns how many were looked at.
 */
export async function renewAll(limit = 200) {
  const rows = await db.brokerConnection.findMany({
    where: { broker: "dhan" }, select: { userId: true, broker: true },
    orderBy: { triedAt: { sort: "asc", nulls: "first" } }, take: limit,
  });
  for (const row of rows) await ensureSession(row.userId, row.broker as BrokerId).catch(() => null);
  return rows.length;
}
