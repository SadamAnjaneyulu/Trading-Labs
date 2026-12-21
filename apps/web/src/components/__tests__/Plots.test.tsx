// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Matrix, ParameterPlot, LinePlot } from "../Plots";
afterEach(cleanup);

it("retains numeric cells and never fills in holes on a rotated surface", () => {
  render(<Matrix title="IV" xName="Strike" yName="Days" grid={{ x:[90,100], y:[7,14], z:[[15,20],[null,25]] }} />);
  fireEvent.click(screen.getByText("3D surface"));
  fireEvent.change(screen.getByRole("slider"), { target:{value:212} });
  expect(screen.getByText(/212°/)).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByRole("img").querySelector("polygon")).toBeNull();
  expect(screen.getByText("25.00")).toBeTruthy();
});

it("does not project a multi-dimensional search onto ambiguous axes", () => {
  const { container } = render(<ParameterPlot rows={[1,2].map(n=>({params:{a:n,b:n,c:n},score:n}))} />);
  expect(container.innerHTML).toBe("");
});

it("lets keyboard users inspect a dated observation", () => {
  render(<LinePlot title="Price" labels={["Mon","Tue"]} values={[0,3]} />);
  fireEvent.change(screen.getByRole("slider"), { target:{value:0} });
  expect(screen.getByText("Mon · 0.00")).toBeTruthy();
});
