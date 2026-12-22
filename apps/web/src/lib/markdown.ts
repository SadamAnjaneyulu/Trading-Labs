/** The little of Markdown a model writes in an answer, split into blocks. Text still being written is fine. Pure. */
export type Block =
  | { kind: "heading" | "code" | "text" | "quote"; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "table"; head: string[]; rows: string[][] };

const ITEM = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/;
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** A bold mark whose partner has not arrived, or never will, is dropped rather than shown. */
const closed = (line: string) => {
  if ((line.match(/\*\*/g)?.length ?? 0) % 2 === 0) return line;
  const i = line.lastIndexOf("**");
  return line.slice(0, i) + line.slice(i + 2);
};

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r/g, "").split("\n");
  const out: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "text", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i].trim().startsWith("```")) code.push(lines[i]);
      out.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const item = ITEM.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim() || /^\s*([-*_])\1{2,}\s*$/.test(line)) flush();
    else if (heading) { flush(); out.push({ kind: "heading", text: closed(heading[1]).replace(/\*\*/g, "") }); }
    else if (/^\s*>/.test(line)) {
      flush();
      const text = closed(line.replace(/^\s*>\s?/, "")), last = out.at(-1);
      if (last?.kind === "quote" && /^\s*>/.test(lines[i - 1] ?? "")) last.text += `\n${text}`;
      else out.push({ kind: "quote", text });
    }
    // A table may leave out its outer pipes; the line of dashes under the head is what makes it one.
    else if (line.includes("|") && RULE.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("|")) {
      flush();
      const head = cells(line).map(closed), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++) rows.push(cells(lines[i]).map(closed));
      i--;
      out.push({ kind: "table", head, rows });
    } else if (item) {
      flush();
      const ordered = item[2] !== undefined, last = out.at(-1);
      if (last?.kind === "list" && last.ordered === ordered && lines[i - 1]?.trim()) last.items.push(closed(item[3]));
      else out.push({ kind: "list", ordered, start: Number(item[2] ?? 1), items: [closed(item[3])] });
    } else para.push(closed(line.replace(/\s+$/, "")));
  }
  flush();
  return out;
}
