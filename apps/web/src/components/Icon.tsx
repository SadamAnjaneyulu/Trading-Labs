/** Line icons drawn on a 20 px grid, 1.6 px stroke. Decorative only: every use sits beside a text label. */
const PATHS = {
  status: "M3 15.5a7 7 0 1 1 14 0M10 15.5l3.2-4.2M3.5 15.5h13",
  live: "M10 10.6a.6.6 0 1 0 0-1.2.6.6 0 0 0 0 1.2ZM6.5 13.5a5 5 0 0 1 0-7M13.5 6.5a5 5 0 0 1 0 7M4 16a8.5 8.5 0 0 1 0-12M16 4a8.5 8.5 0 0 1 0 12",
  pipeline: "M3 4h4v12H3zM8.5 4h4v8h-4zM14 4h3v5h-3z",
  strategies: "M7 5h10M7 10h10M7 15h10M3.5 5h.01M3.5 10h.01M3.5 15h.01",
  assistant: "M10 3v3M10 14v3M3 10h3M14 10h3M5.2 5.2l2 2M12.8 12.8l2 2M14.8 5.2l-2 2M7.2 12.8l-2 2",
  lab: "M8 3h4M8.5 3v4.5L4 15.2A1.2 1.2 0 0 0 5 17h10a1.2 1.2 0 0 0 1-1.8L11.5 7.5V3M6.3 12h7.4",
  validate: "M10 2.8 4 5v4.6c0 3.6 2.5 6.4 6 7.6 3.5-1.2 6-4 6-7.6V5l-6-2.2ZM7.3 10l1.9 1.9 3.6-3.8",
  gates: "M4 4v12M16 4v12M4 7h12M4 13h12M8 7v6M12 7v6",
  prop: "M2 10h4l2-6 4 12 2-6h4",
  funded: "M6 4h8v4a4 4 0 0 1-8 0V4ZM6 5.5H3.5a2.5 2.5 0 0 0 2.6 3M14 5.5h2.5a2.5 2.5 0 0 1-2.6 3M10 12v3M7 17h6",
  data: "M10 7.5c3.6 0 6.5-1 6.5-2.3S13.6 3 10 3 3.5 4 3.5 5.2 6.4 7.5 10 7.5ZM3.5 5.2v9.6C3.5 16 6.4 17 10 17s6.5-1 6.5-2.2V5.2M3.5 10c0 1.3 2.9 2.3 6.5 2.3s6.5-1 6.5-2.3",
  brokers: "M3 7h14v9H3zM7 7V4.5h6V7M3 11h14",
  settings: "M10 12.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8ZM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4",
  plus: "M10 4v12M4 10h12",
  signout: "M8 4H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3M12 6.5 15.5 10 12 13.5M15.5 10H8",
  chevron: "M7 8l3 3 3-3",
  check: "M4.5 10.5l3.3 3.3 7.7-7.8",
  copy: "M7 7h9v9H7zM4 13V4h9",
  log: "M4 5h12M4 10h12M4 15h7",
  search: "M8.8 14.6a5.8 5.8 0 1 0 0-11.6 5.8 5.8 0 0 0 0 11.6ZM13 13l4 4",
  close: "M5 5l10 10M15 5 5 15",
  expand: "M11 4h5v5M9 16H4v-5M16 4l-5.5 5.5M4 16l5.5-5.5",
  arrowRight: "M4 10h12M11 5l5 5-5 5",
  send: "M3 10l14-6.5L13.5 17 10 11.5 3 10Z",
  stop: "M5.5 5.5h9v9h-9z",
  paperclip: "M14 9.5l-5.4 5.4a3 3 0 0 1-4.2-4.2l6.1-6.1a2 2 0 0 1 2.8 2.8L7.2 13.5a1 1 0 0 1-1.4-1.4l5.3-5.3",
  alert: "M10 3.2 2.8 16h14.4L10 3.2ZM10 8v3.6M10 13.8h.01",
  play: "M6 4.5l10 5.5-10 5.5z",
  refresh: "M16 10a6 6 0 1 1-1.7-4.2M16 4v3.5h-3.5",
  trash: "M4.5 6h11M8 6V4.5h4V6M6 6l.8 10h6.4L14 6",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className = "" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      <path d={PATHS[name]} />
    </svg>
  );
}
