"use server";

import { auth, requireUserId } from "@/auth";
import { db } from "@/lib/db";
import { engine, EngineError } from "@/lib/engine";
import { licensedRefusal } from "@/lib/licensed";
import { heldSeries } from "@/lib/research/held";
import { STUDY_MARKETS, studyLabel, studyRequest, tries, type StudyRequest } from "@/lib/research/windowStudy";
import { withEngineSlot } from "@/lib/slots";

/** Runs the study and stores it as a run: every look counts as a try, and the days it showed count as seen. */
export async function runWindowStudy(input: StudyRequest): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  try {
    const userId = await requireUserId();
    const parsed = studyRequest.safeParse(input);
    if (!parsed.success) return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
    const r = parsed.data;
    const market = STUDY_MARKETS[r.symbol];
    const refused = licensedRefusal(market, (await auth())?.user?.email);
    if (refused) return { ok: false, error: refused };
    const locks = await db.oosLock.findMany({ where: { userId }, select: { series: true, oosStart: true } });
    const out = await withEngineSlot(userId, () => engine.windowStudy({ ...r, held: heldSeries(locks) }));
    const run = await db.searchRun.create({
      data: {
        userId,
        label: studyLabel(r),
        grid: { step: r.step, first: r.first, last: r.last },
        combinations: tries(out.rows),
        // `from` and `to` are the days that were read, which the seen days list and the try count use.
        dataset: { market, symbol: r.symbol, timeframe: "1m", from: out.first_day, to: out.last_day, request: r },
        summary: { kind: "window_study", via: "app", ...out },
      },
      select: { id: true },
    });
    return { ok: true, id: run.id };
  } catch (e) {
    if (e instanceof EngineError) return { ok: false, error: e.message };
    console.error(e);
    return { ok: false, error: e instanceof Error && e.message === "Not signed in" ? "Your session ended. Sign in again." : "Something went wrong. Try again." };
  }
}
