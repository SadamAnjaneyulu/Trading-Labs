import { describe, expect, it } from "vitest";
import { parseMarkdown } from "../markdown";
import { lossNote } from "../checks";

describe("an answer with marks in it", () => {
  it("becomes blocks: the user saw raw stars", () => {
    const b = parseMarkdown("**Result** – it lost.  \n\n## Why\n- costs\n- **range** stop\n\n| Metric | Value |\n|---|---|\n| Sharpe | -1.79 |\n1. next");
    expect(b.map((x) => x.kind)).toEqual(["text", "heading", "list", "table", "list"]);
    expect(b[3]).toMatchObject({ head: ["Metric", "Value"], rows: [["Sharpe", "-1.79"]] });
    expect(b[4]).toMatchObject({ ordered: true, items: ["next"] });
  });
  it("reads quotes and tables written without outer pipes", () => {
    const b = parseMarkdown("> careful\n> second\n\nMetric | Value\n--- | ---\nSharpe | 1.2\n\nafter");
    expect(b.map((x) => x.kind)).toEqual(["quote", "table", "text"]);
    expect(b[0]).toMatchObject({ text: "careful\nsecond" });
    expect(b[1]).toMatchObject({ head: ["Metric", "Value"], rows: [["Sharpe", "1.2"]] });
  });
  it("shows no stray stars or broken fence while it is still being written", () => {
    expect(parseMarkdown("Return **-107")).toEqual([{ kind: "text", text: "Return -107" }]);
    expect(parseMarkdown("```\nx = 1")).toEqual([{ kind: "code", text: "x = 1" }]);
    expect(parseMarkdown("| a |")).toEqual([{ kind: "text", text: "| a |" }]);
  });
});

describe("a loss larger than the starting capital", () => {
  const run = (m: object, ex: object = {}) => ({ report: { metrics: { total_trades: 1197, ...m } }, execution: { capital: 793101, contracts: 1, cost_per_contract: 990, ...ex } });
  it("is explained with the run's own numbers", () => {
    const t = lossNote(run({ return_pct: -107.41, max_drawdown_pct: 109.6, net_pnl: -851895 }) as never)!;
    expect(t).toContain("793,101");
    expect(t).toContain("1,185,030");
    expect(t).toContain("+333,135");
  });
  it("is not said of an ordinary loss", () => {
    expect(lossNote(run({ return_pct: -40, max_drawdown_pct: 45, net_pnl: -300000 }) as never)).toBeNull();
  });
});
