import { describe, expect, it } from "vitest";
import { sessionsToday, zoned } from "../sessionsToday";

describe("sessionsToday", () => {
  it("puts NSE at 09:15 to 15:30 IST", () => {
    const s = sessionsToday(Date.parse("2026-12-24T06:00:00Z"));
    const nse = s.rows.find((r) => r.name.startsWith("NSE"))!;
    expect(nse.spans).toHaveLength(1);
    expect(nse.spans[0].left * 24).toBeCloseTo(9.25, 5);
    expect((nse.spans[0].left + nse.spans[0].width) * 24).toBeCloseTo(15.5, 5);
    expect(nse.live).toBe(true);
  });
  it("follows New York's clock change", () => {
    // 09:30 New York is 20:00 IST in winter and 19:00 IST in summer.
    expect(new Date(zoned("2026-12-24", 9, 30, "America/New_York")).toISOString()).toBe("2026-12-24T14:30:00.000Z");
    expect(new Date(zoned("2026-07-08", 9, 30, "America/New_York")).toISOString()).toBe("2026-07-08T13:30:00.000Z");
  });
  it("closes NSE on Saturday, keeps only Friday's US close and all of crypto", () => {
    const s = sessionsToday(Date.parse("2026-12-26T08:00:00Z"));
    expect(s.rows.find((r) => r.name.startsWith("NSE"))!.spans).toHaveLength(0);
    // Friday's 16:00 New York close is 02:30 IST on Saturday.
    const us = s.rows.find((r) => r.name === "US cash")!.spans;
    expect(us).toHaveLength(1);
    expect((us[0].left + us[0].width) * 24).toBeCloseTo(2.5, 5);
    expect(s.rows.find((r) => r.name === "Crypto")!.spans[0].width).toBe(1);
  });
  it("shows Globex's daily stop at 16:00 Chicago", () => {
    const s = sessionsToday(Date.parse("2026-12-23T08:00:00Z"));
    const g = s.rows.find((r) => r.name === "CME Globex")!;
    // 16:00 to 17:00 Chicago is 03:30 to 04:30 IST in winter.
    expect(g.spans).toHaveLength(2);
    expect((g.spans[0].left + g.spans[0].width) * 24).toBeCloseTo(3.5, 5);
    expect(g.spans[1].left * 24).toBeCloseTo(4.5, 5);
  });
});
