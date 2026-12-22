// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Seconds, useRecent } from "@/components/live/LiveOptions";

vi.mock("@/app/actions", () => ({ marketCoverage: vi.fn() }));
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("counts the age each second but redraws its parent only when the snapshot goes stale", () => {
  vi.useFakeTimers();
  let draws = 0;
  const at = new Date().toISOString();
  function Panel() {
    draws++;
    return <p>{useRecent(at) ? "recent" : "stale"} <Seconds since={at} />s</p>;
  }
  const { container } = render(<Panel />);
  act(() => { vi.advanceTimersByTime(29_000); });
  expect(container.textContent).toBe("recent 29s");
  expect(draws).toBe(1);
  act(() => { vi.advanceTimersByTime(2_000); });
  expect(container.textContent).toBe("stale 31s");
  expect(draws).toBe(2);
});
