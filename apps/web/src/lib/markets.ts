/** The instrument list beside every Markets page. Pure. */
import { instruments, type Venue } from "./live/session";

export type Instrument = { venue: Venue; symbol: string; label: string; stock?: boolean };

export const WATCH: { venue: Venue; title: string; source: string; items: Instrument[] }[] = [
  { venue: "india", title: "Indian indices", source: "ICICI Direct", items: instruments("india", "cash").map(([symbol, label]) => ({ venue: "india", symbol, label })) },
  { venue: "india", title: "Indian stocks", source: "ICICI Direct", items: instruments("india", "stock").map(([symbol, label]) => ({ venue: "india", symbol, label, stock: true })) },
  { venue: "crypto", title: "Crypto", source: "Coinbase", items: instruments("crypto", "spot").map(([symbol, label]) => ({ venue: "crypto", symbol, label: label.split(" · ").reverse().join(", ") })) },
  { venue: "us", title: "US markets", source: "Stored data", items: [{ venue: "us", symbol: "future", label: "Index futures" }, { venue: "us", symbol: "cash", label: "Equities" }] },
];

const ALL = WATCH.flatMap((g) => g.items);

export function findInstruments(text: string): Instrument[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return ALL.filter((i) => words.every((w) => `${i.label} ${i.symbol}`.toLowerCase().includes(w)));
}

/** Reads "india:CNXBAN" from the address or from this browser. An unknown Indian code is an ICICI short code someone typed. */
export function parseInstrument(text: string | null | undefined): Instrument | null {
  const [venue, symbol] = (text ?? "").split(":");
  const known = ALL.find((i) => i.venue === venue && i.symbol === symbol);
  if (known) return known;
  return venue === "india" && /^[A-Z0-9&-]{2,20}$/.test(symbol ?? "") ? { venue, symbol, label: symbol, stock: true } : null;
}

/** The kinds of price this instrument has, as [code for `sessionInput`, label]. */
export function kinds(i: Instrument): (readonly [string, string])[] {
  if (i.venue === "us") return [];
  if (i.venue === "crypto") return [["spot", "Spot"], ["perp", "Perpetual"], ["future", "Dated futures"]];
  return i.stock ? [["stock", "Stock"]] : [["cash", "Index"], ["future", "Futures"]];
}

/** Why an instrument has no options here, or null when it has. */
export function noOptions(i: Instrument): string | null {
  if (i.venue === "us") return "US options have no live feed here. Pick an Indian index or a crypto coin on the left.";
  if (i.stock) return "Stock options are not read here. Pick an Indian index or a crypto coin on the left.";
  return null;
}
