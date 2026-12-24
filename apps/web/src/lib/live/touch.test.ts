import { describe, expect, it } from "vitest";
import { touchPoints } from "./touch";

describe("touch distances", () => {
  it("turns a log move into points each way", () => {
    const p = touchPoints(Math.log(1.01), 20_000);
    expect(p.up).toBeCloseTo(200);
    expect(p.down).toBeCloseTo(20_000 - 20_000 / 1.01);
  });
});
