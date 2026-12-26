import { describe, expect, it } from "vitest";
import { readImage, readPaper } from "@/lib/agent";
import { excerpt, parseReading, testRequest } from "@/lib/researchPaper";

const version = { name: "Last half hour", paper_says: "The first half hour predicts the last.", market: "NIFTY", bar: "30m", entry: "buy at 15:00 if the first half hour rose", exit: "session close", my_choices: "", testable: true, why_not: "" };
const json = JSON.stringify({ idea: "Intraday momentum.", versions: [version] });
const reply = (content: string) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { "content-type": "application/json" } });

describe("attached paper", () => {
  it("keeps the opening and the method parts of a long paper, and drops the references", () => {
    const filler = "The history of the exchange is described here at length. ".repeat(400);
    const method = "We construct the signal: buy when the first return is positive, exit at the close. ";
    const text = `TITLE and abstract.\n${filler}\n${method}\n${filler}\nReferences\n${"Smith, J. (2001). ".repeat(200)}`;
    const cut = excerpt(text, 9_000);
    expect(cut.text.length).toBeLessThanOrEqual(9_000);
    expect(cut.text.startsWith("TITLE and abstract.")).toBe(true);
    expect(cut.text).toContain("We construct the signal");
    expect(cut.text).not.toContain("Smith, J.");
    expect(cut.read).toBeLessThan(cut.total);
  });

  it("reads JSON wrapped in a fence, and refuses anything else", () => {
    expect(parseReading("```json\n" + json + "\n```")?.versions[0].name).toBe("Last half hour");
    expect(parseReading("I cannot do that.")).toBeNull();
    expect(parseReading('{"idea":"x","versions":[{"name":"half"}]}')).toBeNull();
  });

  it("lists versions without tools, and asks again when the reply is not the list", async () => {
    const sent: { tools?: unknown }[] = [];
    const f: typeof fetch = async (_u, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return reply(sent.length === 1 ? "Here is what I think." : json);
    };
    const r = await readPaper({ name: "a.pdf", text: "We find intraday momentum. ".repeat(100) }, "test it on Nifty", { GROQ_API_KEY: "k" }, f);
    expect(sent).toHaveLength(2);
    expect(sent[0].tools).toBeUndefined();
    expect(r.ok && r.text).toContain("Nothing has been tested");
    expect(r.steps[0]).toMatchObject({ tool: "read_paper", ok: true });
    expect(testRequest("a.pdf", version)).toContain("NIFTY, 30m bars. Entry: buy at 15:00");
  });

  it("says so when a file has no text to read", async () => {
    const r = await readPaper({ name: "scan.pdf", text: "  " }, "", { GROQ_API_KEY: "k" }, async () => reply(json));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("scanned") });
  });

  it("sends a picture only to Gemini, beside the text, and reads it like a paper", async () => {
    const sent: { url: string; body: { model: string; messages: { content: unknown }[] } }[] = [];
    const f: typeof fetch = async (u, init) => { sent.push({ url: String(u), body: JSON.parse(String(init?.body)) }); return reply(json); };
    const image = "data:image/jpeg;base64,AAAA";
    const r = await readImage({ name: "chart.png", image }, "what rule is drawn", { GROQ_API_KEY: "k", GEMINI_API_KEY: "g" }, f);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain("generativelanguage.googleapis.com");
    const user = sent[0].body.messages.at(-1)!.content as { type: string; image_url?: { url: string } }[];
    expect(user.map((p) => p.type)).toEqual(["text", "image_url"]);
    expect(user[1].image_url?.url).toBe(image);
    expect(r.ok && r.text).toContain("Check the rules against the picture.");
  });

  it("says so when there is no model that sees pictures", async () => {
    const r = await readImage({ name: "chart.png", image: "data:image/png;base64,AAAA" }, "", { GROQ_API_KEY: "k" }, async () => reply(json));
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("Gemini") });
  });
});
