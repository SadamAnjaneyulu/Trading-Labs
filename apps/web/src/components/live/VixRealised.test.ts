import { describe, expect, it } from "vitest";
import { gapNote } from "./VixRealised";

describe("gapNote", () => {
  it("calls the gap real only when the whole range is on one side of zero", () => {
    expect(gapNote({ gap: 2.5, gap_low: 1.1, gap_high: 3.9, separate: 50 })).toContain("unlikely to be luck");
    expect(gapNote({ gap: 0.4, gap_low: -1, gap_high: 1.8, separate: 50 })).toContain("could be luck");
    expect(gapNote({ gap: -3, gap_low: -5, gap_high: -1, separate: 50 })).toContain("3.0 points below");
    expect(gapNote({ gap: 2, gap_low: null, gap_high: null, separate: 4 })).toContain("too few");
  });
});
