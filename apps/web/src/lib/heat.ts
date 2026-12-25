/** Colour scales for heatmaps and surfaces, low to high. They are data, not theme colours, so they are the same in light and dark. No blue or violet. */
export const HEAT = {
  rainbow: { name: "Amber", stops: ["#1b1d21", "#3a3326", "#6b4c1c", "#a8650f", "#e08a1c", "#ffb04d", "#ffe2a8"] },
  viridis: { name: "Red to green", stops: ["#b8322a", "#d9705f", "#e9b7a9", "#ecebe8", "#a9d8c0", "#4fae84", "#0f7a4f"] },
} as const;
export type Heat = keyof typeof HEAT;

export const HEAT_KEY = "tl-heat";
export const readHeat = (): Heat => {
  try { return localStorage.getItem(HEAT_KEY) === "viridis" ? "viridis" : "rainbow"; } catch { return "rainbow"; }
};

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The colour at `t`, 0 to 1, as red, green and blue from 0 to 255. */
export function heatRgb(heat: Heat, t: number): number[] {
  const { stops } = HEAT[heat], at = Math.max(0, Math.min(1, t)) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(at));
  const a = rgb(stops[k]), b = rgb(stops[k + 1]);
  return a.map((v, i) => Math.round(v + (b[i] - v) * (at - k)));
}
export const heatCss = (heat: Heat, t: number) => `rgb(${heatRgb(heat, t).join(" ")})`;

/** Black or white, whichever reads better on that colour. One of the two is always at least 4.5 to 1. */
export function heatText(heat: Heat, t: number): "black" | "white" {
  const [r, g, b] = heatRgb(heat, t).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "black" : "white";
}
