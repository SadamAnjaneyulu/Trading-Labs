import { handleCallback } from "@vercel/queue";
import { processTask } from "@/lib/growwCollector";
import { z } from "zod";

const message = z.discriminatedUnion("type", [
  z.object({type:z.literal("tick"), generation:z.uuid(), due:z.number().int().positive()}).strict(),
  z.object({type:z.literal("archive"), id:z.cuid()}).strict(),
]);

export const maxDuration = 60;
export const POST = handleCallback<unknown>(async (payload,meta) => {
  const task = message.safeParse(payload);
  if (meta.topicName !== "groww-market" || !task.success) return;
  try { await processTask(task.data); }
  catch { throw Error("Market task interrupted"); }
}, {visibilityTimeoutSeconds:90, retry:(_error,meta) => ({afterSeconds:Math.min(300,15*Math.max(1,meta.deliveryCount))})});
