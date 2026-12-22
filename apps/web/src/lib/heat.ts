/** Colour scales for heatmaps and surfaces, low to high. They are data, not theme colours, so they are the same in light and dark. */
export const HEAT = {
  rainbow: { name: "Rainbow", stops: ["#4662d7", "#36aaf9", "#1ae4b6", "#72fe5e", "#c7ef34", "#faba39", "#f66b19", "#cb2a04"] },
  viridis: { name: "Viridis", stops: ["#440154", "#443a83", "#31688e", "#21908c", "#35b779", "#8fd744", "#fde725"] },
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
