import "server-only";
import { db } from "./db";
import { relevantLessons } from "./lessons";

/** The user's lessons that fit this request. A database problem only means none are sent. */
export async function lessonsFor(userId: string, question: string): Promise<string[]> {
  const rows = await db.lesson.findMany({ where: { userId, active: true }, select: { asked: true, text: true }, orderBy: { id: "desc" } }).catch(() => []);
  return relevantLessons(rows, question);
}
