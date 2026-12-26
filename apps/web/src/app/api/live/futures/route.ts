import { auth } from "@/auth";
import { listedFutures } from "@/lib/live/breeze";
import { indices } from "@/lib/live/session";

export const maxDuration = 130;
const reply = (body: unknown, status = 200) => Response.json(body, {status, headers: {"Cache-Control": "private, no-store"}});

export async function GET(req: Request) {
  if (!(await auth())?.user?.id) return reply({error: "Sign in to view contracts."}, 401);
  const params = new URL(req.url).searchParams;
  const venue = params.get("venue"), symbol = params.get("symbol");
  try {
    let dates: string[];
    if (symbol && venue === "india" && indices.some(([code]) => code === symbol)) {
      dates = await listedFutures(symbol);
    } else return reply({error: "Choose an index."}, 400);
    return dates.length ? reply({dates}) : reply({error: "No open dated futures listed for this instrument."}, 404);
  } catch {
    return reply({error: "Could not load the exchange’s contract list. Try again shortly."}, 502);
  }
}
