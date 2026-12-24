// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { ModelPanel } from "../ModelPanel";

const questions = { cases: [{ name: "one", index: 3 }, { name: "two", index: 5 }], all: 9, used: { gemini: 0.42 } };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("stops at once when the model is overloaded, and says so", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: "is overloaded (error 503)" }));
  vi.stubGlobal("fetch", fetcher);
  render(<ModelPanel providers={["gemini"]} stats={[]} {...questions} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  expect((await screen.findByText(/^Stopped: Gemini Flash is overloaded/)).textContent).toContain("Press Test later");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("goes on after one slow answer and stops after two in a row", async () => {
  const slow = { error: "did not answer in time" }, answers = [slow, { passed: false, did: "x" }, slow, slow], cases = [...questions.cases, { name: "three", index: 6 }, { name: "four", index: 7 }];
  const fetcher = vi.fn(async () => Response.json(answers.shift()));
  vi.stubGlobal("fetch", fetcher);
  render(<ModelPanel providers={["cloudflare"]} stats={[]} {...questions} cases={cases} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByText(/^Stopped: Cloudflare Workers AI did not answer in time/);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

it("asks each open question once a press, and shows how much of the day is used", async () => {
  const sent: number[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)).index); return Response.json({ passed: true, did: "x" }); }));
  const need = { passed: 1, tested: 1, need: { one: 0 } };
  render(<ModelPanel providers={["gemini"]} stats={[{ provider: "gemini", calls: 3, failed: 0, medianMs: 1, tokens: 1, lastFailure: null, plain: need, taught: need }]} {...questions} />);
  expect(screen.getByText("42%")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByRole("button", { name: "Test" });
  await screen.findByText("Pass");
  expect(sent).toEqual([5]);
});
