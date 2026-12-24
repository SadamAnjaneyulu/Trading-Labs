import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/brokers/http", async (original) => ({ ...(await original<typeof import("@/lib/brokers/http")>()), request }));
const store = vi.hoisted(() => ({ readConnection: vi.fn(), saveSession: vi.fn(), saveProblem: vi.fn(), claimRenewal: vi.fn() }));
vi.mock("@/lib/brokers/store", () => store);
vi.mock("@/lib/db", () => ({ db: {} }));
import { ensureSession } from "@/lib/brokers/session";
import { totpCode } from "@/lib/totp";

const now = new Date("2026-12-24T05:00:00Z");
const hours = (n: number) => new Date(now.getTime() + n * 3600_000);
const dhan = (left: number) => ({ keys: {}, session: { token: "old", clientId: "1100" }, endsAt: hours(left), account: "1100", stamp: "sealed" });

beforeEach(() => {
  vi.resetAllMocks();
  store.claimRenewal.mockResolvedValue(true);
});

it("makes the codes of RFC 6238", () => {
  // The RFC's test secret "12345678901234567890" in base32; its 8 digit values end in these six.
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  expect(totpCode(secret, 59_000)).toBe("287082");
  expect(totpCode(secret, 1111111109_000)).toBe("081804");
  expect(totpCode(secret, 20000000000_000)).toBe("353130");
  expect(() => totpCode("not-base32!")).toThrow();
});

describe("Dhan", () => {
  it("extends a running login and keeps the new token", async () => {
    store.readConnection.mockResolvedValue(dhan(10));
    request.mockImplementation(async (url: string) => url.endsWith("/RenewToken")
      ? { status: 200, data: { accessToken: "new" } }
      : { status: 200, data: { dhanClientId: "1100", tokenValidity: "25/12/2026 10:30" } });
    await ensureSession("u1", "dhan", { now });
    expect(request.mock.calls[0][1].headers).toEqual({ "access-token": "old", dhanClientId: "1100" });
    expect(store.saveSession).toHaveBeenCalledWith("u1", "dhan", expect.objectContaining({ token: "new" }), new Date("2026-12-25T05:00:00Z"), "1100", "sealed");
  });

  it("keeps the old login and says why when Dhan refuses", async () => {
    store.readConnection.mockResolvedValue(dhan(10));
    request.mockResolvedValue({ status: 400, data: { errorMessage: "Invalid token" } });
    await ensureSession("u1", "dhan", { now });
    expect(store.saveSession).not.toHaveBeenCalled();
    expect(store.saveProblem).toHaveBeenCalledWith("u1", "dhan", expect.stringContaining("Invalid token"));
  });

  it("leaves a fresh login alone, and lets only one caller renew", async () => {
    store.readConnection.mockResolvedValue(dhan(23.5));
    await ensureSession("u1", "dhan", { now });
    store.readConnection.mockResolvedValue(dhan(2));
    store.claimRenewal.mockResolvedValue(false);
    await ensureSession("u1", "dhan", { now });
    expect(request).not.toHaveBeenCalled();
  });
});

it("never tries to renew a broker that needs the user", async () => {
  store.readConnection.mockResolvedValue({ keys: { key: "k", secret: "s" }, session: null, endsAt: null, account: "", stamp: "x" });
  for (const id of ["zerodha", "upstox", "icici"] as const) await ensureSession("u1", id, { now });
  expect(store.claimRenewal).not.toHaveBeenCalled();
});
