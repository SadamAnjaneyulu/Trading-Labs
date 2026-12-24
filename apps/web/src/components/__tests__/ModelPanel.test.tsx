// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { ModelPanel } from "../ModelPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("stops at once when the model is overloaded, and says so", async () => {
  const fetcher = vi.fn(async () => Response.json({ error: "is overloaded (error 503)" }));
  vi.stubGlobal("fetch", fetcher);
  render(<ModelPanel providers={["gemini"]} stats={[]} cases={["one", "two"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  expect((await screen.findByText(/^Stopped: Gemini Flash is overloaded/)).textContent).toContain("Press Test later");
  expect(fetcher).toHaveBeenCalledOnce();
});

it("goes on after one slow answer and stops after two in a row", async () => {
  const slow = { error: "did not answer in time" }, answers = [slow, { passed: false, did: "x" }, slow, slow];
  const fetcher = vi.fn(async () => Response.json(answers.shift()));
  vi.stubGlobal("fetch", fetcher);
  render(<ModelPanel providers={["cloudflare"]} stats={[]} cases={["one", "two"]} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByText(/^Stopped: Cloudflare Workers AI did not answer in time/);
  expect(fetcher).toHaveBeenCalledTimes(4);
});
