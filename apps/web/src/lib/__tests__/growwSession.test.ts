import { expect, it, vi, afterEach } from "vitest";
vi.mock("server-only",()=>({}));
import { nextSession, seal, unseal } from "../growwSession";
afterEach(()=>vi.unstubAllEnvs());

it("binds encrypted credentials to an owner and rejects altered ciphertext",()=>{
  vi.stubEnv("GROWW_ENCRYPTION_KEY","fixture-only-server-key");
  const input = {apiKey:"fixture-only-key",secret:"fixture-only-secret"};
  const encrypted = seal("user-1",input);
  expect(encrypted).not.toContain(input.secret);
  expect(seal("user-1",input)).not.toBe(encrypted);
  expect(unseal("user-1",encrypted)).toEqual(input);
  expect(()=>unseal("user-2",encrypted)).toThrow();
  expect(()=>unseal("user-1",(encrypted[0]==="A"?"B":"A")+encrypted.slice(1))).toThrow();
});

it("runs in session and skips overnight and weekend windows",()=>{
  const next=(x:string)=>nextSession(new Date(x+"Z")).toISOString().slice(0,16);
  expect(next("2026-01-09T03:44")).toBe("2026-01-09T03:45");
  expect(next("2026-01-09T09:59")).toBe("2026-01-09T09:59");
  expect(next("2026-01-09T10:00")).toBe("2026-01-12T03:45");
  expect(next("2026-01-11T05:00")).toBe("2026-01-12T03:45");
});
