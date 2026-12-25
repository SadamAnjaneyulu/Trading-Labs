import "server-only";
/** The signed in user's passed final exams, as the trade lists Prop sim may use: days the rule never saw. */
import { db } from "@/lib/db";
import { EngineError } from "@/lib/engine";
import { examCsv, isFutures, microSize, openAfter, sharedDays, tradingDaysBetween, type ExamTrade } from "@/lib/examLists";
import { FIRMS } from "@/lib/propFirms/catalog";
import { MIN_EXAM_DAYS } from "@/lib/research/seenDays";

type Stored = { bar: number; rows: ExamTrade[] };
export type ExamSource = {
  id: string; name: string; market: string; symbol: string; first: string; last: string; trades: number; minis: number;
  /** By firm: the trades that were still open after its closing time. */
  late: Record<string, number>;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Passed on unseen or new days, on futures, trades on file, and the same rule never failed an exam. */
async function passed(userId: string) {
  const all = await db.finalExam.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 100 });
  const failed = new Set(all.filter((e) => e.status === "fail").map((e) => e.idea));
  return all.flatMap((e) => {
    const [market = "", symbol = ""] = e.series.split("/"), t = e.trades as Stored | null;
    const ok = e.status === "pass" && (e.source === "unseen" || e.source === "new_days") && !failed.has(e.idea) && isFutures(market) && t?.rows?.length && e.lastDay;
    return ok ? [{ id: e.id, name: e.label, market, symbol, first: iso(e.firstDay), last: iso(e.lastDay!), ...t }] : [];
  });
}

export async function listExamSources(userId: string): Promise<ExamSource[]> {
  return (await passed(userId)).map(({ rows, bar, ...e }) => ({
    ...e, trades: rows.length, minis: microSize(e.symbol),
    late: Object.fromEntries(FIRMS.map((f) => [f.id, openAfter(rows, f.flatBy, bar)])),
  }));
}

type Input = { examId?: string; name: string; contracts: number; minis?: number | null };

/** The chosen exams as trade lists, cut to the days they all cover: lists of different lengths are not one history. */
export async function examLists(userId: string, input: Input[]) {
  const mine = await passed(userId);
  const chosen = input.map((l) => {
    const e = mine.find((x) => x.id === l.examId);
    if (!e) throw new EngineError(`"${l.name}" is not a passed exam with trades on file.`);
    return { l, e };
  });
  const days = sharedDays(chosen.map((c) => c.e));
  const shared = days ? tradingDaysBetween(days.first, days.last) : 0;
  if (!days || (chosen.length > 1 && shared < MIN_EXAM_DAYS))
    throw new EngineError(`These exams share only ${shared} trading days, and a combined chance needs ${MIN_EXAM_DAYS}. Use fewer of them.`);
  const lists = chosen.map(({ l, e }) => {
    const rows = e.rows.filter((r) => r.session >= days.first && r.session <= days.last);
    if (!rows.length) throw new EngineError(`"${l.name}" made no trade on the days the chosen exams share.`);
    return { name: l.name, contracts: l.contracts, trades_csv: examCsv(rows), ...(l.minis ? { minis: l.minis } : {}) };
  });
  return { lists, days, currency: "USD" as const };
}
