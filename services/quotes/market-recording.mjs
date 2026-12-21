import { appendFile, open } from "node:fs/promises";
import { extname } from "node:path";

function replayRows({ at, rows }) {
  return rows.map(row => [at, ...row].join(",")).join("\n") + "\n";
}

async function openRecording(path, next) {
  const extension = extname(path);
  const base = extension ? path.slice(0, -extension.length) : path;
  while (true) {
    const name = next === 0 ? path : `${base}.${next}${extension}`;
    try { return { name, file: await open(name, "ax", 0o600), next: next + 1 }; }
    catch (error) { if (error.code !== "EEXIST") throw error; }
    next++;
  }
}

export function createRecording(path) {
  let sequence = 0;
  let segment;
  return async function record(snapshot) {
    const { kind, at, rows } = snapshot;
    const data = replayRows(snapshot);
    const date = at.slice(0, 10);
    const strikes = new Set(kind === "iv" ? rows.map(row => row[1]) : []);
    const tenors = new Set(kind === "iv" ? rows.map(row => row[0]) : []);
    const tooWide = segment && (new Set([...segment.strikes, ...strikes]).size > 60 || new Set([...segment.tenors, ...tenors]).size > 60);
    const differentDepth = segment && kind === "depth" && segment.depth !== rows.length;
    if (!segment || segment.date !== date || differentDepth || tooWide ||
        segment.rows + rows.length > 100_000 || segment.snapshots >= 5_000 || segment.bytes + data.length > 8_000_000) {
      const { name, file, next } = await openRecording(path, sequence);
      try { await file.appendFile(data); } finally { await file.close(); }
      sequence = next;
      segment = { name, date, depth: rows.length, rows: rows.length, snapshots: 1, bytes: data.length, strikes, tenors };
      return;
    }
    await appendFile(segment.name, data, { mode: 0o600 });
    segment.rows += rows.length;
    segment.snapshots++;
    segment.bytes += data.length;
    for (const strike of strikes) segment.strikes.add(strike);
    for (const tenor of tenors) segment.tenors.add(tenor);
  };
}
