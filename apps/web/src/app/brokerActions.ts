"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { z } from "zod";
import { auth } from "@/auth";
import { ADAPTERS } from "@/lib/brokers/adapters";
import { cookieOptions, logIn, LOGIN_COOKIE, redirectUri } from "@/lib/brokers/flow";
import { ensureSession, renewFor } from "@/lib/brokers/session";
import { BrokerError } from "@/lib/brokers/http";
import { endSession, markChecked, readConnection, removeConnection, saveKeys, statuses } from "@/lib/brokers/store";
import { BROKER_IDS, isBroker, type BrokerId, type BrokerStatus, type Portfolio } from "@/lib/brokers/types";
import { vaultReady } from "@/lib/brokers/vault";
import type { Result } from "./actions";

// These are public endpoints: each one checks the session and its own input, and is scoped to the caller.

async function guard<T>(broker: unknown, fn: (userId: string, broker: BrokerId) => Promise<T>): Promise<Result<T>> {
  try {
    const userId = (await auth())?.user?.id;
    if (!userId) return { ok: false, error: "Sign in again." };
    if (!isBroker(broker)) return { ok: false, error: "Unknown broker." };
    return { ok: true, data: await fn(userId, broker) };
  } catch (error) {
    return { ok: false, error: error instanceof BrokerError ? error.message : "Something went wrong. Try again." };
  }
}

const after = (userId: string) => statuses(userId, BROKER_IDS);

const key = z.string().trim().max(2048).regex(/^[!-~]*$/);
const keyInput = z.object({ key: key.min(1), secret: key, totp: z.boolean().optional() }).strict();

export async function saveBrokerKeys(broker: BrokerId, input: { key: string; secret: string; totp?: boolean }): Promise<Result<BrokerStatus[]>> {
  return guard(broker, async (userId, id) => {
    if (id === "dhan") throw new BrokerError("Dhan needs only an access token.");
    const parsed = keyInput.safeParse(input);
    if (!parsed.success) throw new BrokerError("Check the key: it cannot be empty or contain spaces.");
    const { key: apiKey, secret, totp } = parsed.data;
    if (!secret && id !== "icici") throw new BrokerError("Enter the API secret too.");
    if (!vaultReady()) throw new BrokerError("The server has no secret to encrypt keys with, so nothing was saved.");
    await saveKeys(userId, id, secret ? { key: apiKey, secret, ...(totp && id === "groww" ? { totp: true } : {}) } : { key: apiKey }, "••••" + apiKey.slice(-4));
    // Groww needs no login page, so saving the key is also logging in. A refusal is kept and shown on the card.
    if (id === "groww") await ensureSession(userId, id);
    return after(userId);
  });
}

/** The address of the broker's own login page. The user's password is only ever typed there. */
export async function startBrokerLogin(broker: BrokerId): Promise<Result<{ url: string }>> {
  return guard(broker, async (userId, id) => {
    const adapter = ADAPTERS[id];
    if (!adapter.loginUrl) throw new BrokerError(`${adapter.name} has no login page to open.`);
    const saved = await readConnection(userId, id);
    if (!saved) throw new BrokerError(`Save your ${adapter.name} keys first.`);
    const state = randomBytes(16).toString("hex");
    (await cookies()).set(LOGIN_COOKIE, `${id}:${state}`, cookieOptions(600));
    return { url: adapter.loginUrl(saved.keys, redirectUri(await headers(), id), state) };
  });
}

/** Logins that need no redirect: Dhan's pasted token, ICICI's pasted API session, Groww's saved key. */
export async function connectBroker(broker: BrokerId, code?: string): Promise<Result<BrokerStatus[]>> {
  return guard(broker, async (userId, id) => {
    if (id !== "dhan" && id !== "icici" && id !== "groww") throw new BrokerError("Log in on the broker's page.");
    if (code !== undefined && (typeof code !== "string" || code.length > 4096)) throw new BrokerError("That value is too long.");
    if (!vaultReady()) throw new BrokerError("The server has no secret to encrypt the login with, so nothing was saved.");
    await logIn(userId, id, code);
    return after(userId);
  });
}

export async function loadPortfolio(broker: BrokerId): Promise<Result<{ portfolio: Portfolio | null; statuses: BrokerStatus[] }>> {
  return guard(broker, async (userId, id) => {
    let c = await ensureSession(userId, id);
    if (!c?.session) return { portfolio: null, statuses: await after(userId) };
    const readWith = (conn: NonNullable<typeof c>) => ADAPTERS[id].portfolio(conn.keys, conn.session!, new Date());
    try {
      let portfolio: Portfolio;
      try {
        portfolio = await readWith(c);
      } catch (error) {
        // Where a new token needs nothing from the user, one is tried before they are asked for anything.
        if (!(error instanceof BrokerError && error.login && id === "groww")) throw error;
        const old = c.session.token;
        c = await ensureSession(userId, id, { force: true });
        if (!c?.session || c.session.token === old) throw error;
        portfolio = await readWith(c);
      }
      await markChecked(userId, id);
      return { portfolio, statuses: await after(userId) };
    } catch (error) {
      if (error instanceof BrokerError && error.login) await endSession(userId, id);
      throw error;
    }
  });
}

/** Removes the saved keys and login from this site. It does not change anything at the broker. */
export async function disconnectBroker(broker: BrokerId): Promise<Result<BrokerStatus[]>> {
  return guard(broker, async (userId, id) => {
    await removeConnection(userId, id);
    return after(userId);
  });
}

export async function brokerStatus(): Promise<Result<BrokerStatus[]>> {
  return guard("zerodha", async (userId) => {
    await renewFor(userId);
    return after(userId);
  });
}
