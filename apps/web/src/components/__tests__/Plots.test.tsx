// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Matrix, ParameterPlot, LinePlot } from "../Plots";
afterEach(cleanup);

it("retains numeric cells and never fills in holes on a rotated surface", () => {
  render(<Matrix title="IV" xName="Strike" yName="Days" grid={{ x:[90,100], y:[7,14], z:[[15,20],[null,25]] }} />);
  fireEvent.click(screen.getByText("3D view"));
  fireEvent.change(screen.getByRole("slider", { name:/Turn/ }), { target:{value:212} });
  fireEvent.change(screen.getByRole("slider", { name:/Tilt/ }), { target:{value:60} });
  expect(screen.getByText("212°")).toBeTruthy();
  expect(screen.getByText("60°")).toBeTruthy();
  // three quotes are three dots, and no sheet is stretched over the missing one
  expect(screen.getByRole("img").querySelectorAll("circle")).toHaveLength(3);
  expect(screen.getByRole("img").querySelector('polygon[fill^="color-mix"]')).toBeNull();
  fireEvent.click(screen.getByText("Reset view"));
  expect(screen.getByText("35°")).toBeTruthy();
  fireEvent.click(screen.getByText("Numbers"));
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByRole("cell", { name:"25.00" })).toBeTruthy();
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

it("uses the supplied domain for color and surface height, and marks clipped scale endpoints", () => {
  const { container } = render(<Matrix title="IV" xName="Strike" yName="Days" unit="%" domain={[0, 20]}
    grid={{ x:[90,100], y:[7,14], z:[[0,10],[20,25]] }} />);
  expect(screen.getByLabelText(/Color scale 0.00% to ≥20.00%/)).toBeTruthy();
  expect(screen.getByText("25.00%")).toBeTruthy();
  fireEvent.click(screen.getByText("3D view"));
  const fills = [...container.querySelectorAll("circle")].map((c) => c.getAttribute("fill"));
  expect(fills).toHaveLength(4);
  expect(new Set(fills).size).toBe(3);   // 20 and 25 share the top of the scale
  expect(container.querySelectorAll('polygon[fill^="color-mix"]').length).toBeGreaterThan(1);
  expect(screen.getByText(/Higher implied volatility/)).toBeTruthy();
});

it("never leaves an old value on the inspected cell", () => {
  const props = { title:"Score", xName:"A", yName:"B", grid:{x:[1],y:[2],z:[[3]]} };
  const { rerender } = render(<Matrix {...props} />);
  fireEvent.click(screen.getByRole("cell", { name:"3.00" }));
  expect(screen.getByText(/A 1 · B 2 · 3.00/)).toBeTruthy();
  rerender(<Matrix {...props} grid={{...props.grid,z:[[4]]}} />);
  expect(screen.queryByText(/A 1 · B 2 · 3.00/)).toBeNull();
  expect(screen.getByText(/A 1 · B 2 · 4.00/)).toBeTruthy();
  rerender(<Matrix {...props} grid={{x:[5],y:[2],z:[[4]]}} />);
  expect(screen.getByText("Inspect any cell for its coordinates.")).toBeTruthy();
});

it("writes every tick in full, including steps of 2.5", () => {
  render(<LinePlot title="Price" labels={["a","b"]} values={[0,10]} />);
  expect(screen.getByText("2.5")).toBeTruthy();
  expect(screen.getByText("7.5")).toBeTruthy();
});
