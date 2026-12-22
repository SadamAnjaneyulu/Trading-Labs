import "server-only";
import { ADAPTERS } from "./adapters";
import { BrokerError } from "./http";
import { readConnection, saveKeys, saveSession } from "./store";
import type { BrokerId } from "./types";

/** Set when a broker login starts from our page, and required when the broker sends the user back. */
export const LOGIN_COOKIE = "broker_login";
/** Carries the reason a login failed back to the page, so it never sits in an address. */
export const ERROR_COOKIE = "broker_error";

export const cookieOptions = (maxAge: number) => ({
  httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge,
});

/** This site's address as the visitor sees it. It has to equal the redirect URL registered with the broker. */
export function redirectUri(headers: { get(name: string): string | null }, broker: BrokerId): string {
  const host = headers.get("x-forwarded-host") ?? headers.get("host") ?? "localhost:3000";
  const proto = headers.get("x-forwarded-proto")?.split(",")[0] ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}/api/brokers/callback/${broker}`;
}

/** Starts today's login from the saved keys and whatever the broker handed back. Dhan needs only the token. */
export async function logIn(userId: string, broker: BrokerId, code?: string, redirect?: string) {
  const adapter = ADAPTERS[broker];
  const saved = await readConnection(userId, broker);
  if (!saved && broker !== "dhan") throw new BrokerError(`Save your ${adapter.name} keys first.`);
  const opened = await adapter.open(saved?.keys ?? {}, { code, redirectUri: redirect }, new Date());
  // Dhan has no keys to save first, so the row is made only once its token is known to work.
  if (broker === "dhan") await saveKeys(userId, broker, {}, "");
  await saveSession(userId, broker, opened.session, opened.endsAt, opened.account);
}
