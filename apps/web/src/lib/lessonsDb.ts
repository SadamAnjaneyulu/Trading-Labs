import "server-only";
import { db } from "./db";
import { refusedRule, relevantLessons, standingLessons, standingRule } from "./lessons";

/** The user's standing rules, then their lessons that fit this request. A database problem only means none are sent. */
export async function lessonsFor(userId: string, question: string): Promise<string[]> {
  const rows = await db.lesson.findMany({ where: { userId, active: true }, select: { asked: true, text: true, always: true }, orderBy: { id: "desc" } }).catch(() => []);
  return [...standingLessons(rows), ...relevantLessons(rows.filter((r) => !r.always), question)];
}

/**
 * Keeps a standing rule the message sets, in the user's own words. Returns the rule kept, or null when the message
 * sets none, the rule is refused, or the database is down.
 */
export async function keepStandingRule(userId: string, message: string): Promise<string | null> {
  const rule = standingRule(message);
  if (!rule || refusedRule(rule)) return null;
  try {
    if ((await db.lesson.count({ where: { userId } })) >= 100) return null;
    const same = await db.lesson.findFirst({ where: { userId, always: true, text: rule } });
    if (!same) await db.lesson.create({ data: { userId, asked: message.slice(0, 500), text: rule, always: true } });
    return rule;
  } catch {
    return null;
  }
}
