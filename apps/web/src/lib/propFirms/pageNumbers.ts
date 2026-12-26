/** The money amounts, percentages and limits on a firm's rule page, so a change in them can be noticed. */
const NUMBERS = /\$\s?\d[\d,]*(?:\.\d+)?\s?[kK]?\b|\d+(?:\.\d+)?\s?%|\b\d+\s?(?:minis?|micros?|contracts?|(?:trading |winning |calendar )?days?|payouts?)\b/g;

/** Clock times: "3:10 PM", "5pm", "15:10". Read only on the pages that give a firm's closing time. */
const TIMES = /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[ap]\.?m\b\.?)?|\b(?:1[0-2]|[1-9])\s?[ap]\.?m\b\.?/gi;
export const isTime = (n: string): boolean => /^\d{1,2}(:\d\d)?[ap]m$|^\d{1,2}:\d\d$/.test(n);

export function pageNumbers(html: string, times = false): string[] {
  const text = html
    .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#36;|&dollar;/g, "$")
    .replace(/&#37;|&percnt;/g, "%")
    .replace(/\s+/g, " ");
  const found = (text.match(NUMBERS) ?? []).map((m) => m.toLowerCase().replace(/[\s,]/g, ""));
  const clock = times ? (text.match(TIMES) ?? []).map((m) => m.toLowerCase().replace(/[\s.]/g, "")) : [];
  return [...found, ...clock].sort();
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
