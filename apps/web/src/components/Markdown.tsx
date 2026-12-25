import { memo, type ReactNode } from "react";
import { parseMarkdown } from "@/lib/markdown";

/** The agent's answer as a reader sees it: headings, lists, tables and bold, never the marks that ask for them. */
const MARKS = /(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w)|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^()\s]+\)|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*]))/;

function inline(text: string): ReactNode[] {
  return text.split(MARKS).map((part, i) => {
    if (part.length > 4 && ((part.startsWith("**") && part.endsWith("**")) || (part.startsWith("__") && part.endsWith("__")))) return <strong key={i} className="font-semibold text-text">{part.slice(2, -2)}</strong>;
    if (part.length > 4 && part.startsWith("~~") && part.endsWith("~~")) return <s key={i}>{part.slice(2, -2)}</s>;
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={i} className="num rounded-[4px] bg-raise px-1 py-px text-label">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]\n]+)\]\(([^()\s]+)\)$/.exec(part);
    // Only web pages and pages of this site become links; anything else keeps just its words.
    if (link) return /^(https?:\/\/|\/(?!\/))/.test(link[2]) ? <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="underline">{link[1]}</a> : link[1];
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-2.5 break-words text-body leading-relaxed">
      {parseMarkdown(text).map((b, i) => {
        if (b.kind === "heading") return <h4 key={i} className="pt-1 text-lead font-semibold">{inline(b.text)}</h4>;
        if (b.kind === "quote") return <blockquote key={i} className="whitespace-pre-line border-l-2 border-line pl-3 text-dim">{inline(b.text)}</blockquote>;
        if (b.kind === "code") return <pre key={i} className="max-h-80 overflow-auto rounded-[var(--r-pane)] border border-line bg-raise p-3 text-label">{b.text}</pre>;
        if (b.kind === "list") {
          const Tag = b.ordered ? "ol" : "ul";
          return (
            <Tag key={i} start={b.ordered ? b.start : undefined} className={`space-y-1 pl-5 ${b.ordered ? "list-decimal" : "list-disc"}`}>
              {b.items.map((t, k) => <li key={k}>{inline(t)}</li>)}
            </Tag>
          );
        }
        if (b.kind === "table")
          return (
            <div key={i} className="overflow-x-auto">
              <table className="num text-label">
                <thead><tr>{b.head.map((c, k) => <th key={k} className="border-b border-line px-3 py-1 text-left font-medium text-mute first:pl-0">{inline(c)}</th>)}</tr></thead>
                <tbody>{b.rows.map((r, n) => <tr key={n}>{r.map((c, k) => <td key={k} className="border-b border-line-soft px-3 py-1 first:pl-0">{inline(c)}</td>)}</tr>)}</tbody>
              </table>
            </div>
          );
        return <p key={i} className="whitespace-pre-line">{inline(b.text)}</p>;
      })}
    </div>
  );
});
