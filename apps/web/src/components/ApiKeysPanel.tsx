"use client";

import { useEffect, useState, useTransition } from "react";
import { createApiKey, listApiKeys, revokeApiKey } from "@/app/actions";
import { useOutput } from "./Output";
import { ErrorNote, Saved } from "./ui";
import { Icon } from "./Icon";

type Key = { id: string; name: string; prefix: string; createdAt: Date | string; lastUsedAt?: Date | string | null };

const when = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "Never");

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg border border-line bg-raise p-3 pr-20 text-[14px] leading-relaxed">{text}</pre>
      <button
        type="button"
        className="btn btn-sm absolute right-1.5 top-1.5"
        aria-label={`Copy ${label}`}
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
        <Icon name={done ? "check" : "copy"} size={14} />
        {done ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Make and revoke personal API keys, and copy the exact commands that connect Claude Code, Codex or Gemini. */
export function ApiKeysPanel() {
  const { log } = useOutput();
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [origin, setOrigin] = useState("https://your-app.vercel.app");

  useEffect(() => {
    setOrigin(window.location.origin);
    listApiKeys().then((r) => (r.ok ? setKeys(r.data) : setErr(r.error)));
  }, []);

  const mcp = `${origin}/api/mcp`;
  const keyRef = fresh ?? "tl_your_key";

  return (
    <section className="panel lg:col-span-2">
      <h2 className="panel-title">API and MCP access</h2>
      <p className="mb-4 max-w-3xl leading-relaxed text-dim">
        Let Claude Code, Codex, Gemini or any program run the same research tools as the agent: backtests, in and out of sample validation,
        time of day studies and sandboxed Python. Every run lands in your research ledger. A key acts as you, so keep it out of chats and repositories.
      </p>

      <form
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setErr(null);
            const r = await createApiKey(name);
            if (!r.ok) return setErr(r.error);
            setFresh(r.data.key);
            setName("");
            setKeys((k) => [{ id: r.data.id, name: r.data.name, prefix: r.data.prefix, createdAt: r.data.createdAt, lastUsedAt: null }, ...(k ?? [])]);
            log(`API key made: ${r.data.name}`);
          });
        }}
      >
        <label className="field min-w-64 flex-1">
          <span>Key name</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on my laptop" maxLength={60} />
        </label>
        <button type="submit" className="btn-primary" disabled={pending || !name.trim()}>
          {pending ? "Making" : "Make a key"}
        </button>
      </form>

      {fresh && (
        <div className="mb-4 rounded-[var(--r-ctl)] border border-accent/50 bg-accent-soft p-3">
          <p className="mb-2 text-[14.5px] font-medium">Copy this key now. It is shown once and only its fingerprint is stored.</p>
          <CopyBlock text={fresh} label="the API key" />
          <button type="button" className="btn btn-sm mt-2" onClick={() => setFresh(null)}>I saved it</button>
        </div>
      )}

      {err && <div className="mb-3"><ErrorNote>{err}</ErrorNote></div>}

      {keys && keys.length > 0 && (
        <div className="table-wrap mb-5">
          <table className="table">
            <thead>
              <tr><th>Name</th><th>Starts with</th><th>Made</th><th>Last used</th><th /></tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.id}>
                  <td>{k.name}</td>
                  <td className="num">{k.prefix}…</td>
                  <td>{when(k.createdAt)}</td>
                  <td>{when(k.lastUsedAt)}</td>
                  <td className="text-right">
                    {confirm === k.id ? (
                      <span className="inline-flex gap-2">
                        <button
                          type="button"
                          className="btn-danger btn-sm"
                          disabled={pending}
                          onClick={() =>
                            start(async () => {
                              const r = await revokeApiKey(k.id);
                              if (!r.ok) return setErr(r.error);
                              setKeys((all) => (all ?? []).filter((x) => x.id !== k.id));
                              setConfirm(null);
                              log(`API key revoked: ${k.name}`);
                            })
                          }
                        >
                          Revoke for good
                        </button>
                        <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirm(null)}>Keep it</button>
                      </span>
                    ) : (
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirm(k.id)}>Revoke</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {keys && keys.length === 0 && !fresh && <p className="hint mb-5">No keys yet.</p>}
      {fresh && <Saved>Key ready. The commands below already include it.</Saved>}

      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="mb-1.5 text-[15px] font-semibold">Claude app (Connectors, Add custom connector)</h3>
          <CopyBlock label="the connector settings" text={`URL: ${mcp}\nSign in: API key, sent as Authorization: Bearer\nKey: ${keyRef}`} />
        </div>
        <div>
          <h3 className="mb-1.5 text-[15px] font-semibold">Claude Code</h3>
          <CopyBlock label="the Claude Code command" text={`claude mcp add --transport http trading-labs ${mcp} \\\n  --header "Authorization: Bearer ${keyRef}"`} />
        </div>
        <div>
          <h3 className="mb-1.5 text-[15px] font-semibold">Codex (~/.codex/config.toml)</h3>
          <CopyBlock label="the Codex settings" text={`[mcp_servers.trading-labs]\nurl = "${mcp}"\nbearer_token_env_var = "TRADING_LABS_KEY"\n\n# then in your shell: export TRADING_LABS_KEY=${keyRef}`} />
        </div>
        <div>
          <h3 className="mb-1.5 text-[15px] font-semibold">Gemini CLI (~/.gemini/settings.json)</h3>
          <CopyBlock label="the Gemini settings" text={`{\n  "mcpServers": {\n    "trading-labs": {\n      "httpUrl": "${mcp}",\n      "headers": { "Authorization": "Bearer ${keyRef}" }\n    }\n  }\n}`} />
        </div>
        <div>
          <h3 className="mb-1.5 text-[15px] font-semibold">Any program (REST)</h3>
          <CopyBlock label="the curl example" text={`curl ${origin}/api/v1 -H "Authorization: Bearer ${keyRef}"\n\ncurl -X POST ${origin}/api/v1/tools/list_market_data \\\n  -H "Authorization: Bearer ${keyRef}" -H "content-type: application/json" -d '{}'`} />
        </div>
      </div>
      <p className="hint mt-3">
        Check a key with the REST example: it answers <code>{"\"ok\": true"}</code>. For Postman or code generators, use the{" "}
        <a className="underline" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">OpenAPI description</a>. The full guide is docs/API.md in the repository.
      </p>
    </section>
  );
}
