// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useIndiaFeed } from "@/components/live/feeds";

class FakeSource {
  static CONNECTING = 0;
  static CLOSED = 2;
  static all: FakeSource[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  listeners = new Map<string, (e: { data: string }) => void>();
  constructor(public url: string) { FakeSource.all.push(this); }
  addEventListener(name: string, f: (e: { data: string }) => void) { this.listeners.set(name, f); }
  close() { this.readyState = FakeSource.CLOSED; }
  emit(name: string, data: unknown) { this.listeners.get(name)!({ data: JSON.stringify(data) }); }
  /** The server finishes the response; a real EventSource would now retry the same URL. */
  ends(state = FakeSource.CONNECTING) { this.readyState = state; this.onerror?.(); }
}

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); FakeSource.all = []; });

const meta = (centre: number) => ({ expiries: ["2026-12-24"], expiry: "2026-12-24", subscribed: 1, centre });

it("opens the next connection around the centre the strikes moved to", () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  const { unmount } = renderHook(() => useIndiaFeed(true, "NIFTY", ""));
  act(() => FakeSource.all[0].emit("meta", meta(24000)));
  act(() => FakeSource.all[0].emit("meta", meta(24800)));
  act(() => FakeSource.all[0].ends());
  act(() => { vi.advanceTimersByTime(3000); });
  expect(FakeSource.all).toHaveLength(2);
  expect(FakeSource.all[0].readyState).toBe(FakeSource.CLOSED);      // or it would also retry on its own
  expect(FakeSource.all[1].url).toContain("centre=24800");
  unmount();
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(FakeSource.all).toHaveLength(2);
});

it("says so, and stops, when the desk refuses the connection", () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", FakeSource);
  const { result } = renderHook(() => useIndiaFeed(true, "NIFTY", ""));
  act(() => FakeSource.all[0].ends(FakeSource.CLOSED));
  act(() => { vi.advanceTimersByTime(60_000); });
  expect(FakeSource.all).toHaveLength(1);
  expect(result.current.error).toMatch(/sign in again/);
});
