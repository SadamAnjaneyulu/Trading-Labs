"use client";
import { useEffect, useState } from "react";

/** The conventions file for an outside AI, with the app's own address filled in. */
export function ConventionsPanel({ template }: { template: string }) {
  const [origin, setOrigin] = useState("https://your-app.vercel.app");
  const [done, setDone] = useState(false);
  useEffect(() => setOrigin(window.location.origin), []);
  const text = template.replaceAll("{{origin}}", origin);

  const download = (file: string) => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="panel lg:col-span-2">
      <h2 className="panel-title">Rules file for your AI</h2>
      <p className="mb-4 max-w-3xl leading-relaxed text-dim">
        Save this as CLAUDE.md (Claude Code) or AGENTS.md (Codex and others) in the folder your AI works in. It holds the desk&apos;s research rules, the
        code contract and how to report, the same rules the MCP server sends. It has no key in it.
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <button type="button" className="btn-ghost btn-sm" onClick={() => download("CLAUDE.md")}>Download CLAUDE.md</button>
        <button type="button" className="btn-ghost btn-sm" onClick={() => download("AGENTS.md")}>Download AGENTS.md</button>
        <button
          type="button"
          className="btn-ghost btn-sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setDone(true);
              setTimeout(() => setDone(false), 2000);
            } catch {
              /* the text stays selectable */
            }
          }}
        >
          {done ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="max-h-96 overflow-auto rounded-[var(--r-pane)] border border-line bg-raise p-3 text-label leading-relaxed whitespace-pre-wrap">{text}</pre>
    </section>
  );
}
