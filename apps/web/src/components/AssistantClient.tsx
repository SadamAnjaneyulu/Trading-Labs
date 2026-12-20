"use client";

import { ChatThread } from "./AgentChat";
import { Empty } from "./ui";

export function AssistantClient({ ready }: { ready: boolean }) {
  if (!ready)
    return (
      <div className="panel max-w-3xl">
        <Empty title="The research agent needs a model key">
          Add GROQ_API_KEY to the web project&apos;s environment variables on Vercel, then redeploy. The API and MCP server work without it, so
          Claude Code or any other AI can already drive the lab.
        </Empty>
      </div>
    );
  return (
    <div className="max-w-4xl">
      <ChatThread />
    </div>
  );
}
