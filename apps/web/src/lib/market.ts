// Shared validation for the feed writer and local replay. CSV contents stay in the browser.
export type Kind = "iv" | "depth";
export type Frame = { at: string; rows: number[][] };
export type Source = { symbol: string; provider: string; clock: "observed" | "exchange"; at: string };
export type MarketResponse = { sources: Source[]; selected: Source & Frame | null };
export const maxAge = (kind: Kind) => kind === "iv" ? 90_000 : 30_000;
export const maxRows = (kind: Kind) => kind === "iv" ? 3600 : 50;

export function validateRows(kind: Kind, rows: number[][]) {
  const iv = kind === "iv";
  if (!Array.isArray(rows) || rows.length < (iv ? 4 : 1) || rows.length > maxRows(kind))
    throw Error(iv ? "Use 4–3,600 IV points per snapshot." : "Use 1–50 bid and ask levels per snapshot.");
  const terms = new Set<number>(), strikes = new Set<number>(), keys = new Set<string>();
  rows.forEach((row, i) => {
    if (!Array.isArray(row) || row.length !== (iv ? 3 : 4) || row.some(v => !Number.isFinite(v) || v <= 0))
      throw Error("Each row needs " + (iv ? 3 : 4) + " positive numbers.");
    const [a,b,c,d] = row;
    if (iv) {
      if (!Number.isInteger(a) || a > 3650 || b > 1e10 || c > 1000) throw Error("Check days (1–3650), strike and annual IV in percent.");
      const key = a + "/" + b;
      if (keys.has(key)) throw Error("Duplicate expiry and strike. Use one underlying and option side.");
      keys.add(key); terms.add(a); strikes.add(b);
    } else {
      if (a >= c || c > 1e10 || Math.max(b,d) > 1e12) throw Error("Check sizes and ensure each bid is below its ask.");
      if (i && (a >= rows[i-1][0] || c <= rows[i-1][2])) throw Error("Start at the best bid and ask, then move outwards without duplicates.");
    }
  });
  if (iv && (Math.min(terms.size, strikes.size) < 2 || Math.max(terms.size,strikes.size) > 60))
    throw Error("Use 2–60 strikes and 2–60 expiries per snapshot.");
}

export function parseRecording(kind: Kind, raw: string): Frame[] {
  if (!raw.trim() || raw.length > 8_000_000) throw Error("Choose a nonempty recording up to 8 MB.");
  const frames: Frame[] = [];
  const width = kind === "iv" ? 3 : 4;
  const lines = raw.trim().split(/\r?\n/);
  if (lines.length > 100000) throw Error("Split the recording into files of up to 100,000 rows.");
  for (const [i, line] of lines.entries()) {
    const fields = line.split(/[,;\t]/).map(x => x.trim());
    if (i === 0 && /^(timestamp|at|time)$/i.test(fields[0])) continue;
    const dated = fields.length === width + 1;
    const stamp = dated ? fields.shift()! : "";
    if (fields.length !== width || (dated && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(Z|[+-]\d\d:\d\d)$/.test(stamp) || !Number.isFinite(Date.parse(stamp)))))
      throw Error("Check the timestamp and column count on line " + (i+1) + ".");
    const at = stamp && new Date(stamp).toISOString();
    if (frames.at(-1)?.at !== at) {
      if (frames.length && (!at || !frames[0].at || at < frames.at(-1)!.at))
        throw Error("Use increasing timestamps on every row, or omit them for a single snapshot.");
      if (frames.length >= 5000 || (frames.length && Date.parse(at)-Date.parse(frames[0].at) >= 86400000))
        throw Error("Use one session of less than 24 hours and at most 5,000 snapshots.");
      frames.push({at,rows:[]});
    }
    frames.at(-1)!.rows.push(fields.map(Number));
  }
  if (!frames.length) throw Error("This recording has no data rows.");
  for (const frame of frames) {
    validateRows(kind,frame.rows);
    if (kind === "depth" && frame.rows.length !== frames[0].rows.length)
      throw Error("Use a consistent number of levels throughout this recording.");
  }
  if (kind === "iv") ivAxes(frames);
  return frames;
}

export function ivAxes(frames: Frame[]) {
  const x = new Set<number>(), y = new Set<number>();
  let low = Infinity, high = -Infinity;
  for (const {rows} of frames) for (const [day,strike,value] of rows) {
    x.add(strike); y.add(day); low = Math.min(low,value); high = Math.max(high,value);
  }
  // Each frame is capped at 60 strikes. Allow a moving strike range during replay.
  if (x.size > 120 || y.size > 60 || x.size*y.size > 3600)
    throw Error("Choose a shorter replay window. The combined IV grid allows 120 strikes, 60 expiries and 3,600 cells.");
  const sorted = (s: Set<number>) => [...s].sort((a,b) => a-b);
  return {x:sorted(x), y:sorted(y), domain:[low,high] as [number,number]};
}

export function ivGrid(frame: Frame, {x,y}: ReturnType<typeof ivAxes>) {
  const cells = new Map(frame.rows.map(([d,k,v]) => [d+"/"+k,v]));
  const z = y.map(d => x.map(k => cells.get(d+"/"+k) ?? null));
  const flags = z.flatMap((row,i) => row.flatMap((v,j) => {
    const a = row[j-1], b = row[j+1];
    if (a == null || b == null || v == null) return [];
    const offset = v - (a + (b-a)*(x[j]-x[j-1])/(x[j+1]-x[j-1]));
    return Math.abs(offset) >= 2 ? [{days:y[i],strike:x[j],iv:v,offset}] : [];
  })).sort((a,b) => Math.abs(b.offset)-Math.abs(a.offset));
  return {x,y,z,flags};
}

export function depthStats({rows}: Frame) {
  const [bid,bidQty,ask,askQty] = rows[0];
  let bids = 0, asks = 0;
  for (const row of rows) { bids += row[1]; asks += row[3]; }
  return { bids, asks, imbalance:(bids-asks)/(bids+asks), mid:(bid+ask)/2, spread:ask-bid,
    microprice:(ask*bidQty+bid*askQty)/(bidQty+askQty) };
}

export function depthStudy(frames: Frame[]) {
  const points = frames.map(depthStats);
  const gaps = frames.slice(1).map((f,i) => Date.parse(f.at)-Date.parse(frames[i].at));
  const ordered = [...gaps].sort((a,b) => a-b);
  const median = ordered.length ? (ordered[Math.floor((ordered.length-1)/2)] + ordered[Math.floor(ordered.length/2)])/2 : 0;
  const groups = ["Bid-heavy", "Balanced", "Ask-heavy"].map(label => ({label,n:0,total:0}));
  let skipped = 0;
  gaps.forEach((gap,i) => {
    if (gap > 3*median || gap > 60000) { skipped++; return; }
    const p = points[i], group = groups[p.imbalance > .2 ? 0 : p.imbalance < -.2 ? 2 : 1];
    group.n++; group.total += points[i+1].mid - p.mid;
  });
  return {points,groups,median,skipped};
}

export function demoFrames(kind: Kind): Frame[] {
  return Array.from({length:kind === "iv" ? 16 : 80}, (_,i) => {
    const at = new Date(Date.UTC(2025,0,6,4,0,i*(kind === "iv" ? 30 : 5))).toISOString();
    const rows: number[][] = [];
    if (kind === "iv") {
      for (const d of [7,14,30,60,90]) for (let strike = 80; strike <= 120; strike += 5) {
        const bump = strike === 100 && d === 14 ? 7*Math.exp(-((i-8)**2)/8) : 0;
        const value = 18 + (strike-102)**2*.016 + 32/d + Math.sin(i/3 + d/40) + bump;
        rows.push([d,strike,Number(value.toFixed(2))]);
      }
    } else {
      const bid = 10000 + 5*Math.round(3*Math.sin(i/7)+Math.cos(i*1.9));
      for (let j=0;j<5;j++) rows.push([(bid-5*j)/100, 160+Math.round(105*Math.sin(i/4+j*.3)),
        (bid+5*(1+j))/100, 150+Math.round(105*Math.cos(i/4+j*.35))]);
    }
    return {at,rows};
  });
}
