// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MarketTape } from "../MarketTape";

afterEach(() => {cleanup(); vi.unstubAllGlobals();});

it("clearly separates a disconnected feed from historical examples", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({sources:[],selected:null})));
  render(<MarketTape kind="depth" />);
  await screen.findByText("Waiting for a feed");
  expect(screen.queryByText("Synthetic example")).toBeNull();
  fireEvent.click(screen.getByText("Historical replay"));
  fireEvent.click(screen.getByText("Try sample replay"));
  expect(screen.getByText("Through sample 80")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Observation"),{target:{value:0}});
  expect(screen.getByText("Through sample 1")).toBeTruthy();
  expect(screen.getAllByRole("cell",{name:"—"})).toHaveLength(3);
});

it("labels an old IV feed and retains the exact values in 3D", async () => {
  const selected = {provider:"Groww",symbol:"NSE:NIFTY:CE",clock:"observed",at:"2020-01-01T00:00:00Z",
    rows:[[7,95,22],[7,100,27],[7,105,20],[14,100,18]]};
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({sources:[selected],selected})));
  render(<MarketTape kind="iv" />);
  await screen.findByText(/Stale/);
  fireEvent.click(screen.getByText("3D view"));
  fireEvent.click(screen.getByText("Numbers"));
  expect(screen.getByRole("cell",{name:"27.00%"})).toBeTruthy();
  expect(screen.getByText(/\+6.00 points vs neighbors/)).toBeTruthy();
});
