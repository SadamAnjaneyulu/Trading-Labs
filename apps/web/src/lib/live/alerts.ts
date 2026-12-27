/** Price alerts, kept in this browser. They are only checked while the chart's page is open. */
export type Alert = { id: string; price: number; above: boolean; at: number; hit?: number };

export const MOST_ALERTS = 20;
const key = (instrument: string) => `tl-alerts:${instrument}`;
const isAlert = (a: unknown): a is Alert => {
  const x = a as Alert;
  return !!x && typeof x.id === "string" && Number.isFinite(x.price) && x.price > 0 && typeof x.above === "boolean" && Number.isFinite(x.at);
};

export function loadAlerts(instrument: string): Alert[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key(instrument)) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isAlert).slice(0, MOST_ALERTS) : [];
  } catch { return []; }
}

export function saveAlerts(instrument: string, alerts: Alert[]) {
  try {
    if (alerts.length) localStorage.setItem(key(instrument), JSON.stringify(alerts));
    else localStorage.removeItem(key(instrument));
  } catch { /* storage is blocked: they last until the page is closed */ }
}

/** An alert at `price`, which waits for the price to come to it from where it is now. */
export const newAlert = (price: number, last: number, now: number): Alert =>
  ({ id: Math.random().toString(36).slice(2, 10), price, above: price >= last, at: now });

/**
 * Marks the alerts the price has reached: by the newest price, or by the high or low of a bar that opened after the
 * alert was set. The same list comes back when nothing changed.
 */
export function reached(alerts: Alert[], bars: { at: number; high: number; low: number }[], newest: number, now: number): Alert[] {
  let changed = false;
  const out = alerts.map((a) => {
    if (a.hit) return a;
    const touched = (a.above ? newest >= a.price : newest <= a.price)
      || bars.some((b) => b.at > a.at && (a.above ? b.high >= a.price : b.low <= a.price));
    if (!touched) return a;
    changed = true;
    return { ...a, hit: now };
  });
  return changed ? out : alerts;
}
