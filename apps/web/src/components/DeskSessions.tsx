"use client";

import { useEffect, useState } from "react";
import { sessionsToday } from "@/lib/sessionsToday";

/** Which markets are open across today, India time, with a line at now. */
export function DeskSessions({ at }: { at?: number }) {
  const [now, setNow] = useState(at ?? 0);
  useEffect(() => {
    if (at) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [at]);
  if (!now) return <div className="h-40" />;
  const s = sessionsToday(now);
  const clock = new Date(now).toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" });
  return (
    <div>
      <ul className="space-y-2.5">
        {s.rows.map((r) => (
          <li key={r.name} className="grid grid-cols-[9.5rem_minmax(0,1fr)] items-center gap-3 text-body">
            <span className={`truncate ${r.live ? "font-medium" : "text-dim"}`}>{r.name}</span>
            <span className="relative h-4 rounded-[3px] bg-raise">
              {r.spans.map((x, i) => (
                <i key={i} className={`absolute inset-y-0 rounded-[3px] ${r.live ? "bg-accent" : "bg-line-strong"}`} style={{ left: `${x.left * 100}%`, width: `${x.width * 100}%` }} />
              ))}
              <b aria-hidden className="absolute -inset-y-1 w-0.5 bg-text" style={{ left: `${s.now * 100}%` }} />
            </span>
          </li>
        ))}
      </ul>
      <div className="num mt-2 grid grid-cols-[9.5rem_minmax(0,1fr)] gap-3 text-caption text-mute">
        <span>now {clock}</span>
        <span className="flex justify-between">{["00", "06", "12", "18", "24"].map((h) => <span key={h}>{h}</span>)}</span>
      </div>
    </div>
  );
}
