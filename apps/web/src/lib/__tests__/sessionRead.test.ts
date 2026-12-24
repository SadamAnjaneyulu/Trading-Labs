import { describe, expect, it } from "vitest";
import { futureDates, market } from "../live/breeze";
import { minute, readSession, smileNote, surfaceNote } from "../live/session";
import type { AnalyzedSlice } from "../live/types";

const start = Date.parse("2026-12-22T09:15:00+05:30");
function path(n: number, step: (i: number) => number) {
  let open = 100;
  return Array.from({length:n}, (_, i) => {
    const close = open + step(i);
    const b = {at: start+i*minute, open, close, high: Math.max(open, close), low: Math.min(open, close)};
    open = close;
    return b;
  });
}

describe("session context", () => {
  it("waits for the first 15 closes and uses only the most recent 30 for direction", () => {
    expect(readSession(path(14, () => 1), "india")?.regime).toBe("Opening");
    expect(readSession(path(15, () => 1), "india")?.regime).toBe("Trending up");
    const r = readSession(path(70, i => i < 40 ? 1 : -1), "india")!;
    expect(r.regime).toBe("Trending down");
    expect(r.change).toBeCloseTo(.1);
    expect(r.hi).toBe(115);
    expect(r.lo).toBe(100);
    expect(readSession(path(24, i => i%2 ? 1 : -1), "india")?.regime).toBe("Range-like");
    expect(readSession(path(20, () => 0), "india")?.regime).toBe("No movement");
  });
  it("suppresses regimes with a missing first or intermediate minute", () => {
    const bars = path(20, () => 1);
    expect(readSession(bars.slice(1), "india")?.gap).toBe(true);
    expect(readSession(bars.filter((_,i) => i !== 7), "india")?.regime).toBe("Missing bars");
  });
  it("states skew as two prices with no view on direction", () => {
    const s: AnalyzedSlice = {expiry:"2026-12-24", forward:25000, forward_strikes:3, T:.01, atm_iv:.12, rows:[],
      skew:{atm:.12, put:.13, call:.11, put_strike:24712.4, call_strike:25260, skew:1/6},
      skew_prev:{atm:.12, put:.125, call:.111, put_strike:24700, call_strike:25250, skew:.12}};
    const note = smileNote(s);
    expect(note).toContain("put (near 24,712) has 13.0% volatility");
    expect(note).toContain("call (near 25,260) has 11.0%");
    expect(note).toContain("is 17%; at the previous close it was 12%");
    expect(note).toContain("not a forecast of direction");
    expect(note).not.toMatch(/traders|risk/i);
    expect(smileNote({...s, skew_prev:null})).not.toContain("previous close");
    expect(smileNote({...s, skew:null})).toContain("do not reach");
    expect(surfaceNote([s])).toContain("two");
    expect(surfaceNote([s,{...s, T:.1, expiry:"2027-01-08", atm_iv:.10}])).toContain("near expiry carries more");
  });
  it("extracts listed contracts without combining products or past dates", () => {
    const rows = ["1,FUTIDX,NIFTY,FUTURE,29-Dec-2026", "2,FUTIDX,NIFTY,FUTURE,22-Dec-2026",
      "3,OPTIDX,NIFTY,OPTION,26-Dec-2026", "4,FUTIND,BSESEN,FUTURE,31-Dec-2026"];
    const now = new Date("2026-12-22T10:01:00Z");
    expect(futureDates(rows.join("\n"),"NIFTY",now)).toEqual(["2026-12-29"]);
    expect(futureDates(rows.join("\n"),"BSESEN",now)).toEqual(["2026-12-31"]);
    expect(market("BANKEX").options).toBe("BFO");
  });
});
