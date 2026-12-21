import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRecording } from "./market-recording.mjs";

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "lab-market-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("CSV appends replay frames and rotates on depth or UTC date changes", async t => {
  const directory = await fixture(t);
  const path = join(directory, "depth.csv");
  await writeFile(path, "previous session\n");
  const record = createRecording(path);
  const first = { kind: "depth", at: "2026-01-06T00:00:00.000Z", rows: [[100, 4, 101, 5], [99, 7, 102, 8]] };
  await record(first);
  await record({ ...first, at: "2026-01-06T00:00:01.000Z" });
  await record({ ...first, rows: [first.rows[0]], at: "2026-01-06T00:00:02.000Z" });
  await record({ ...first, rows: [first.rows[0]], at: "2026-01-07T00:00:00.000Z" });
  assert.deepEqual((await readdir(directory)).sort(), ["depth.1.csv", "depth.2.csv", "depth.3.csv", "depth.csv"]);
  assert.equal(await readFile(path, "utf8"), "previous session\n");
  assert.equal(await readFile(join(directory, "depth.1.csv"), "utf8"),
    "2026-01-06T00:00:00.000Z,100,4,101,5\n2026-01-06T00:00:00.000Z,99,7,102,8\n" +
    "2026-01-06T00:00:01.000Z,100,4,101,5\n2026-01-06T00:00:01.000Z,99,7,102,8\n");
});

test("IV CSV rotates before a session exceeds the strike or tenor limits", async t => {
  const directory = await fixture(t);
  const path = join(directory, "iv.csv");
  const record = createRecording(path);
  const strikes = Array.from({ length: 60 }, (_, i) => i + 100);
  const rows = (tenors, prices) => tenors.flatMap(days => prices.map(strike => [days, strike, 21.5]));
  await record({ kind: "iv", at: "2026-01-06T00:00:00.000Z", rows: rows([1, 2], strikes) });
  await record({ kind: "iv", at: "2026-01-06T00:00:01.000Z", rows: rows(Array.from({ length: 60 }, (_, i) => i + 1), [159, 160]) });
  await record({ kind: "iv", at: "2026-01-06T00:00:02.000Z", rows: rows([60, 61], [159, 160]) });
  assert.deepEqual((await readdir(directory)).sort(), ["iv.1.csv", "iv.2.csv", "iv.csv"]);
  assert.equal((await readFile(path, "utf8")).trimEnd().split("\n").length, 120);
  assert.ok((await readFile(join(directory, "iv.2.csv"), "utf8")).endsWith("2026-01-06T00:00:02.000Z,61,160,21.5\n"));
});
