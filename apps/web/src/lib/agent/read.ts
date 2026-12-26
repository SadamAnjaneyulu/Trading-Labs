/**
 * Reading an attached paper or picture into versions to test. No tools are offered: what a paper says can make
 * nothing happen.
 */
import { PROVIDER_NAMES } from "../agentProviders";
import type { WireMessage } from "../agentTokens";
import type { Meter } from "../meter";
import { excerpt, parseReading, READ_IMAGE_PROMPT, READ_PROMPT, readingText, type PaperReading } from "../researchPaper";
import { callAny, freshHealth, isGemini, NO_KEY, pause, targets } from "./providers";
import { AI_SETTINGS } from "./settings";
import type { AgentReply, Env } from "./types";

/** Reads an attached paper into versions to test. No tools: the paper's text can make nothing happen. */
export async function readPaper(paper: { name: string; text: string }, note: string, env: Env, fetcher: typeof fetch = fetch, wait: typeof pause = pause, meter?: Meter): Promise<AgentReply> {
  const fail = (error: string): AgentReply => ({ ok: false, error, steps: [] });
  const ts = targets(env);
  if (!ts.length) return fail(NO_KEY);
  const cut = excerpt(paper.text);
  if (cut.total < 500) return fail("That file has almost no readable text. A scanned PDF is pictures of pages, which cannot be read yet.");
  const messages: WireMessage[] = [
    { role: "system", content: READ_PROMPT },
    { role: "user", content: `${note ? `What I want from it: ${note.slice(0, 1_000)}\n\n` : ""}Paper "${paper.name}":\n${cut.text}` },
  ];
  const health = freshHealth();
  const deadline = Date.now() + AI_SETTINGS.questionBudgetMs;
  // A reply that is not the asked for JSON is asked for once more.
  for (let tries = 0; tries < 2; tries++) {
    const got = await callAny(ts, health, messages, null, fetcher, deadline, wait, undefined, meter);
    if (!got) break;
    const reading = parseReading(got.reply.content);
    if (!reading) continue;
    const result: PaperReading = { ...reading, name: paper.name, read: cut.read, total: cut.total };
    return { ok: true, text: readingText(result), providers: [got.provider], steps: [{ tool: "read_paper", args: { name: paper.name }, ok: true, result }] };
  }
  const status = [...health.problems].map(([p, m]) => `${PROVIDER_NAMES[p]} ${m}`).join(". ");
  return fail(status ? `${status}. Wait a minute and attach it again.` : "The paper could not be turned into rules. Attach it again, or paste the method section as your message.");
}

/** An attached picture, read like a paper. Only Gemini sees pictures here, so only Gemini is asked. */
export async function readImage(picture: { name: string; image: string }, note: string, env: Env, fetcher: typeof fetch = fetch, wait: typeof pause = pause, meter?: Meter): Promise<AgentReply> {
  const fail = (error: string): AgentReply => ({ ok: false, error, steps: [] });
  const ts = targets(env).filter((t) => isGemini(t.provider));
  if (!ts.length) return fail("Reading a picture needs the Gemini key, and it is not set on the server.");
  const messages: WireMessage[] = [
    { role: "system", content: READ_IMAGE_PROMPT },
    { role: "user", content: `${note ? `What I want from it: ${note.slice(0, 1_000)}\n\n` : ""}Picture "${picture.name}".`, image: picture.image },
  ];
  const health = freshHealth();
  const deadline = Date.now() + AI_SETTINGS.questionBudgetMs;
  for (let tries = 0; tries < 2; tries++) {
    const got = await callAny(ts, health, messages, null, fetcher, deadline, wait, undefined, meter);
    if (!got) break;
    const reading = parseReading(got.reply.content);
    if (!reading) continue;
    const result: PaperReading = { ...reading, name: picture.name, read: 1, total: 1 };
    return { ok: true, text: readingText(result).replace("I read the whole text. Check the rules against the paper.", "Check the rules against the picture."),
      providers: [got.provider], steps: [{ tool: "read_paper", args: { name: picture.name }, ok: true, result }] };
  }
  const status = [...health.problems].map(([p, m]) => `${PROVIDER_NAMES[p]} ${m}`).join(". ");
  return fail(status ? `${status}. Wait a minute and attach it again.` : "The picture could not be turned into rules. Attach it again, or type what it shows.");
}
