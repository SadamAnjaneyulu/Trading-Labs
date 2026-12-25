import { expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({auth:vi.fn(), lock:vi.fn(), profile:vi.fn(), recent:vi.fn()}));
vi.mock("@/lib/live/recent", () => ({recentSessions:h.recent, breezeCode:(s:string) => s === "BANKNIFTY" ? "CNXBAN" : s}));
vi.mock("@/auth", () => ({auth:h.auth}));
vi.mock("@/lib/research/tools", () => ({lockStart:h.lock}));
vi.mock("@/lib/engine", () => ({engine:{sessionProfile:h.profile}, EngineError:Error}));
vi.mock("@/lib/slots", () => ({withEngineSlot: (_:string, load:()=>unknown) => load()}));
import { GET } from "./route";
it("derives the historical cutoff from the viewer’s earliest instrument lock", async () => {
  const req = new Request("https://desk.test/api/live/profile?market=nse&symbol=NIFTY");
  expect((await GET(req)).status).toBe(401);
  h.auth.mockResolvedValue({user:{id:"test"}});
  h.lock.mockResolvedValue("2025-01-02");
  h.profile.mockResolvedValue({sessions:60});
  expect((await GET(new Request(req.url+"&before=2027-01-01"))).status).toBe(400);
  expect(h.profile).not.toHaveBeenCalled();
  expect((await GET(req)).status).toBe(200);
  expect(h.lock).toHaveBeenCalledWith("test",{market:"nse",symbol:"NIFTY"});
  expect(h.profile).toHaveBeenCalledWith({market:"nse",symbol:"NIFTY",before:"2025-01-02"});
  h.recent.mockResolvedValueOnce([{at:1}]);
  await GET(new Request("https://desk.test/api/live/profile?market=nse&symbol=BANKNIFTY"));
  expect(h.recent).toHaveBeenLastCalledWith("test","CNXBAN");             // ICICI's own code for it
  expect(h.profile).toHaveBeenLastCalledWith({market:"nse",symbol:"BANKNIFTY",before:"2025-01-02",recent:[{at:1}]});
});
