/**
 * A cost a model sends is kept only when the user wrote that number next to a word for it. A free model once added
 * a 0.1% fee on top of the published futures charges, and the test failed on a cost nobody gave. Pure.
 */
const NAMES: Record<string, string> = {
  cost_per_contract: "costs?|brokerage|commission|charges|fees?",
  fee_pct: "fees?|brokerage|commission|charges|costs?",
  slippage_points: "slippage",
};

function said(words: string, names: string, value: number): boolean {
  const text = words.toLowerCase().replace(/(\d),(?=\d)/g, "$1");
  if (value === 0 && new RegExp(`\\b(no|zero|without)\\s+(?:\\w+\\s+(?:and|or)\\s+)?(?:${names})`).test(text)) return true;
  for (const m of text.matchAll(new RegExp(`\\b(?:${names})\\b`, "g"))) {
    const near = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30);
    if ([...near.matchAll(/(?<![\w.])\d+(?:\.\d+)?(?!\.?\d)/g)].some((n) => Number(n[0]) === value)) return true;
  }
  return false;
}

/** The arguments without the costs the user never gave, so the desk fills the published ones in. */
export function theirCosts<T>(args: T, words: string): T {
  if (!words || !args || typeof args !== "object") return args;
  const out = { ...(args as Record<string, unknown>) };
  if (out.execution && typeof out.execution === "object")
    out.execution = Object.fromEntries(Object.entries(out.execution as Record<string, unknown>).filter(([k, v]) => !NAMES[k] || (typeof v === "number" && said(words, NAMES[k], v))));
  if (Array.isArray(out.ideas)) out.ideas = out.ideas.map((i) => theirCosts(i, words));
  if (out.args) out.args = theirCosts(out.args, words);
  return out as T;
}
