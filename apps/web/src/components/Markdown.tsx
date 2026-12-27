import { memo, type ReactNode } from "react";
import { parseMarkdown } from "@/lib/markdown";

/** The agent's answer as a reader sees it: headings, lists, tables and bold, never the marks that ask for them. */
const MARKS = /(\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w)|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^()\s]+\)|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*]))/;

function inline(text: string): ReactNode[] {
  return text.split(MARKS).map((part, i) => {
    if (part.length > 4 && ((part.startsWith("**") && part.endsWith("**")) || (part.startsWith("__") && part.endsWith("__")))) return <strong key={i} className="font-semibold text-text">{part.slice(2, -2)}</strong>;
    if (part.length > 4 && part.startsWith("~~") && part.endsWith("~~")) return <s key={i}>{part.slice(2, -2)}</s>;
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) return <code key={i} className="num rounded-[4px] border border-line bg-raise px-1.5 py-px font-mono text-[13px]">{part.slice(1, -1)}</code>;
    const link = /^\[([^\]\n]+)\]\(([^()\s]+)\)$/.exec(part);
    // Only web pages and pages of this site become links; anything else keeps just its words.
    if (link) return /^(https?:\/\/|\/(?!\/))/.test(link[2]) ? <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent">{link[1]}</a> : link[1];
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-2.5 break-words text-[14.5px] leading-relaxed">
      {parseMarkdown(text).map((b, i) => {
        if (b.kind === "heading") return <h4 key={i} className="pt-1.5 text-[15.5px] font-bold tracking-[-0.01em] text-text">{inline(b.text)}</h4>;
        if (b.kind === "quote") return <blockquote key={i} className="whitespace-pre-line rounded-r-[6px] border-l-[3px] border-accent/50 bg-desk/70 px-3 py-2 text-dim">{inline(b.text)}</blockquote>;
        if (b.kind === "code") return <pre key={i} className="max-h-80 overflow-auto rounded-[8px] border border-line bg-desk p-3 font-mono text-[13px] leading-relaxed">{b.text}</pre>;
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
            <div key={i} className="overflow-x-auto rounded-[8px] border border-line bg-panel">
              <table className="num w-full border-collapse text-[13.5px]">
                <thead>
                  <tr className="bg-desk">
                    {b.head.map((c, k) => <th key={k} className="whitespace-nowrap border-b border-line px-3 py-2 text-left font-semibold text-dim">{inline(c)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r, n) => (
                    <tr key={n} className="group/row hover:bg-raise/50">
                      {r.map((c, k) => <td key={k} className="border-b border-line-soft px-3 py-1.5 group-last/row:border-b-0">{inline(c)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        return <p key={i} className="whitespace-pre-line">{inline(b.text)}</p>;
      })}
    </div>
  );
});
