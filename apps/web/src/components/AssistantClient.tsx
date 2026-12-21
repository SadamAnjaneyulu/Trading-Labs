"use client";

import { ChatThread } from "./AgentChat";
import { Empty } from "./ui";

export function AssistantClient({ ready }: { ready: boolean }) {
  if (!ready)
    return (
      <div className="panel max-w-3xl">
        <Empty title="The research agent needs a model key">
          Set GROQ_API_KEY or NVIDIA_API_KEY in the Vercel web project, then redeploy.
        </Empty>
      </div>
    );
  return (
    <div className="max-w-4xl">
      <ChatThread />
    </div>
  );
}
