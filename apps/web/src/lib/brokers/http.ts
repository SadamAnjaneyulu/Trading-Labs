import "server-only";
import { request as https } from "node:https";

export class BrokerError extends Error {
  /** `login` marks an answer that only logging in again can fix. */
  constructor(message: string, readonly login = false) {
    super(message);
    this.name = "BrokerError";
  }
}

export type Reply = { status: number; data: unknown };
export type Init = { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string };

const LIMIT = 5_000_000;

/**
 * One HTTPS call to a broker. node:https and not fetch, because ICICI reads need a GET with a body.
 * Redirects are not followed, so credentials never travel to another host.
 */
export function request(url: string, { method = "GET", headers = {}, body }: Init = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const unreachable = () => reject(new BrokerError("The broker did not answer. Try again."));
    const req = https(url, {
      method,
      headers: { Accept: "application/json", ...headers, ...(body !== undefined ? { "Content-Length": String(Buffer.byteLength(body)) } : {}) },
      signal: AbortSignal.timeout(10_000),
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > LIMIT) req.destroy();
        else chunks.push(chunk);
      });
      res.on("error", unreachable);
      res.on("end", () => {
        let data: unknown;
        try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { data = undefined; }
        resolve({ status: res.statusCode ?? 0, data });
      });
    });
    req.on("error", unreachable);
    req.end(body);
  });
}
