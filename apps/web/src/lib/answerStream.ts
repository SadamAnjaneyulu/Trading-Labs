import type { AgentStep } from "./agent/types";

/**
 * Reads an answer that the app sends while it is written, one JSON object per line. `draw` gets the words and steps so
 * far. Resolves with the closing reply, and throws if the line ends without one. Pure.
 */
export async function followAnswer(res: Response, draw: (content: string, steps: AgentStep[]) => void) {
  const reader = res.body!.getReader(), decoder = new TextDecoder();
  let buffer = "", content = "";
  let steps: AgentStep[] = [];
  for (;;) {
    const part = await reader.read();
    buffer += decoder.decode(part.value, { stream: !part.done });
    const lines = buffer.split("\n");
    buffer = lines.pop()!;
    for (const line of lines) {
      const e = JSON.parse(line);
      // The closing reply carries no steps: they are the ones already received.
      if (e.type === "done") return { status: e.status as number, reply: { ...e.reply, steps } };
      if (e.type === "text") content += e.delta;
      else if (e.type === "reset") content = "";
      else if (e.type === "step") steps = [...steps, e.step];
      draw(content, steps);
    }
    if (part.done) throw new Error("the answer was cut off");
  }
}
