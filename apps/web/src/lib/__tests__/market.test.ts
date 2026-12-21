import { describe, expect, it } from "vitest";
import { depthStudy, ivAxes, ivGrid, parseRecording } from "../market";

const iv = (at: string, points: number[][]) => points.map(([d, k, v]) => `${at},${d},${k},${v}`).join("\n");

describe("market replay", () => {
  it("groups dated rows, accepts ordered timestamps, and rejects backwards replay", () => {
    const raw = [iv("2025-01-01T10:00:00Z", [[5, 90, 20], [5, 100, 25], [10, 90, 21], [10, 100, 26]]),
      iv("2025-01-01T10:00:01Z", [[5, 90, 21], [5, 100, 26], [10, 90, 22], [10, 100, 27]])].join("\n");
    expect(parseRecording("iv", raw)).toHaveLength(2);
    expect(() => parseRecording("iv", raw.split("\n").reverse().join("\n"))).toThrow(/increasing timestamps/);
    expect(() => parseRecording("depth", "2025-01-01T10:00:00Z,100,1,101")).toThrow(/positive numbers/);
  });

  it("sorts IV axes, leaves missing cells blank, interpolates residuals, and derives domain", () => {
    const rows = [[10, 110, 20], [5, 110, 22], [10, 90, 20], [5, 90, 20], [10, 100, 30], [5, 100, 30]];
    const axes = ivAxes([{ at: "", rows }]);
    expect(axes).toEqual({ x: [90, 100, 110], y: [5, 10], domain: [20, 30] });
    const grid = ivGrid({ at: "", rows: rows.filter(([d, k]) => !(d === 5 && k === 100)) }, axes);
    expect(grid.z[0]).toEqual([20, null, 22]);
    expect(grid.flags).toHaveLength(1);
    expect(grid.flags[0].offset).toBe(10);
  });

  it("keeps a moving strike range on one bounded grid", () => {
    const frame=(first:number)=>({at:"",rows:Array.from({length:60},(_,i)=>[7,first+i,25])});
    expect(ivAxes([frame(1),frame(2)]).x).toHaveLength(61);
    expect(()=>ivAxes([frame(1),frame(61),frame(121)])).toThrow(/shorter replay/);
  });

  it("reports replay gaps without changing earlier observations", () => {
    const frame = (at: string, bid: number): { at: string; rows: number[][] } => ({ at, rows: [[bid, 2, bid + 2, 1]] });
    const frames = [frame("2025-01-01T10:00:00Z", 100), frame("2025-01-01T10:00:01Z", 101),
      frame("2025-01-01T10:02:00Z", 102)];
    const result = depthStudy(frames);
    expect(result.points.map(p => p.mid)).toEqual([101, 102, 103]);
    expect(result.median).toBe(60000);
    expect(result.skipped).toBe(1);
    expect(result.points[0].mid).toBe(101);
  });
});
