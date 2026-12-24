/** The money amounts, percentages and limits on a firm's rule page, so a change in them can be noticed. */
const NUMBERS = /\$\s?\d[\d,]*(?:\.\d+)?\s?[kK]?\b|\d+(?:\.\d+)?\s?%|\b\d+\s?(?:minis?|micros?|contracts?|(?:trading |winning |calendar )?days?|payouts?)\b/g;

export function pageNumbers(html: string): string[] {
  const text = html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#36;|&dollar;/g, "$")
    .replace(/&#37;|&percnt;/g, "%")
    .replace(/\s+/g, " ");
  return (text.match(NUMBERS) ?? []).map((m) => m.toLowerCase().replace(/[\s,]/g, "")).sort();
}

/** What one list has that the other does not, counting repeats. */
export function difference(a: string[], b: string[]): string[] {
  const left = new Map<string, number>();
  for (const x of b) left.set(x, (left.get(x) ?? 0) + 1);
  return a.filter((x) => {
    const n = left.get(x) ?? 0;
    if (n > 0) left.set(x, n - 1);
    return n === 0;
  });
}
