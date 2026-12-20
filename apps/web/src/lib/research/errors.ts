import { EngineError } from "@/lib/engine";
import { ToolInputError } from "./tools";

/** A tool failure as a message the caller can act on, with the HTTP status that fits it. */
export function toolError(e: unknown): { status: number; message: string } {
  if (e instanceof ToolInputError) return { status: 422, message: e.message };
  if (e instanceof EngineError) {
    if (/already in progress/.test(e.message)) return { status: 429, message: e.message };
    return { status: 502, message: e.message };
  }
  if (e instanceof Error && /sandbox|code (failed|crashed|ran longer)|trades file|too many trades/i.test(e.message)) return { status: 422, message: e.message };
  console.error(e);
  return { status: 500, message: "Something went wrong on the server. Try again." };
}
