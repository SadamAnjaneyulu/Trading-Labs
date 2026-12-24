import { describe, expect, it } from "vitest";
import { ACCOUNTS } from "@/lib/propFirms/catalog";
import { catalogValue, withChanges } from "@/lib/propFirms/overrides";
import { decide, readValue, tables, type Reading } from "@/lib/propFirms/reader";

const table = (rows: string[][]) => `<table><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td><p><b>${c}</b></p></td>`).join("")}</tr>`).join("")}</tbody></table>`;

const PAGE = `<h2>Parameters</h2>${table([
  ["Parameters", "Rapid $25,000", "Rapid $50,000"], ["Maximum Loss Limit (EOD)", "$1,000", "$2,000"],
  ["Daily Loss Limit", "None", "None"], ["Max Contracts", "3 mini / 30 micros", "5 mini / 50 micro"],
])}<p>EOD plan</p>${table([["Parameters", "Rapid EOD $50,000"], ["Maximum Loss Limit (EOD)", "$1,700"]])}
<p>Rapid Daily:</p>${table([["Account Size", "Base Price"], ["$50K", "$299.99"]])}`;

describe("reading a rule from a page's tables", () => {
  const t = tables(PAGE);
  const q = { size: 50000, label: /^maximum loss limit/i, column: /^rapid \$/i };

  it("takes the plan's own column", () => {
    expect(readValue(t, q, "max_drawdown")).toBe(2000);
    expect(readValue(t, { ...q, column: /^rapid eod/i }, "max_drawdown")).toBe(1700);
    expect(readValue(t, { ...q, label: /^daily loss/i }, "daily_loss_limit")).toBe(0);
    expect(readValue(t, { ...q, label: /^max contract/i }, "minis")).toBe(5);
  });

  it("takes a size's row, under the named heading", () => {
    expect(readValue(t, { size: 50000, label: /^base price/i, before: /rapid daily\W*$/i }, "eval_fee")).toBe(299.99);
  });

  it("gives nothing when the page is ambiguous or silent", () => {
    expect(readValue(t, { size: 50000, label: /^maximum loss limit/i }, "max_drawdown")).toBeNull(); // two plans, two values
    expect(readValue(t, { ...q, size: 100000 }, "max_drawdown")).toBeNull();
  });
});

describe("when a rule changes by itself", () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, n));
  const step = (prev: Reading | null, read: number | null, n: number) => decide("max_drawdown", prev, read, 2000, day(n));

  it("needs the old value read first, then the new one on two days", () => {
    expect(step(null, 2500, 1)).toBeNull(); // never proven: left alone
    let s = step(null, 2000, 1);
    s = step(s, 2500, 2);
    expect(s).toMatchObject({ value: null, pending: 2500 });
    expect(decide("max_drawdown", s, 2500, 2000, new Date(day(2).getTime() + 3600_000))).toMatchObject({ value: null });
    s = step(s, 2500, 3);
    expect(s).toMatchObject({ value: 2500, base: 2000, changedAt: day(3) });
    expect(step(s, null, 4)).toMatchObject({ value: 2500 }); // an unreadable day changes nothing
    expect(step(s, 2000, 5)).toMatchObject({ value: null }); // the firm put it back
  });

  it("ignores a value too far from the old one", () => {
    let s = step(null, 2000, 1);
    s = step(step(s, 50000, 2), 50000, 4);
    expect(s).toMatchObject({ value: null, pending: null });
  });

  it("applies a change only while the catalog still holds the value it was read against", () => {
    const a = ACCOUNTS.find((x) => x.id === "topstep-combine-50K")!;
    const change = { accountId: a.id, field: "max_drawdown" as const, base: 2000, value: 2500, changedAt: "2027-01-03" };
    expect(catalogValue(a, "max_drawdown")).toBe(2000);
    expect(withChanges([a], [change])[0]!.rules.max_drawdown).toBe(2500);
    expect(withChanges([a], [{ ...change, base: 1800 }])[0]!.rules.max_drawdown).toBe(2000);
    expect(a.rules.max_drawdown).toBe(2000);
  });
});
