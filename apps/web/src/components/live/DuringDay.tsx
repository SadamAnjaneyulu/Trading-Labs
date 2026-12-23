"use client";

import { useEffect, useState } from "react";
import type { Intraday } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { ExpiryWarning, Levels, share } from "./MorningCard";
import { price } from "./PriceChart";

const HEADLINE = { calmer: "Today is running calmer than expected", usual: "Today is running about as expected", hotter: "Today is running hotter than expected" };
const STEP = 5 * 60_000;

/** Reads once, then again just after each 5 minute bar closes. An older reading stays on screen if one read fails. */
function useReading(on: boolean) {
  const [state, set] = useState<{ data?: Intraday; error?: string }>({});
  useEffect(() => {
    if (!on) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      let again = true;
      try {
        const r = await fetch("/api/markets/morning/now", { signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(115_000)]) });
        const data = await r.json();
        if (ctrl.signal.aborted) return;
        if (r.ok) { set({ data }); again = !data.final; }
        else {
          set((old) => ({ data: old.data, error: data.error || "No reading returned." }));
          again = r.status !== 401;
        }
      } catch {
        if (!ctrl.signal.aborted) set((old) => ({ data: old.data, error: "The reading did not finish. It will be tried again." }));
      }
      // Indian clock time is a whole number of 5 minute steps from UTC, so the next close is the next step.
      if (again && !ctrl.signal.aborted) timer = setTimeout(read, STEP - (Date.now() % STEP) + 15_000);
    }
    void read();
    return () => { ctrl.abort(); clearTimeout(timer); };
  }, [on]);
  return state;
}

function Answer({ data: d }: { data: Intraday }) {
  return (
    <div className="space-y-3">
      <p className="text-[22px] font-semibold leading-snug">{HEADLINE[d.label]}. From here, one standard deviation to the close is {price(d.sd_points)} points ({pct01(d.sd, 2)}).</p>
      {d.stale && <p className="text-[15px] font-medium text-caution">The stored data ends on {d.data_to}. If NSE traded after that, download it first, or this reading is wrong.</p>}
      <ExpiryWarning date={d.date} fittedTo={d.fitted_to} />
      <p className="text-[15px] text-dim">As at {d.as_at} IST on {d.date}: Nifty {price(d.price)}, from an open of {price(d.open)}.</p>
      <p className="text-[15.5px]">The rest of the day is expected to move <b className="num">{d.reading.toFixed(2)}×</b> what 9:15 expected. After readings like this, it moved <b className="num">{d.followed.moved.toFixed(2)}×</b> over {d.followed.days} past days.</p>
      <Levels levels={d.levels} at={d.price} name="Now" />
      <p className="text-[15.5px]">{d.closes.map((c, i) => <span key={c.sd}>{i ? ", and within " : "From this time of day, the close stayed within "}{c.sd} SD of the price on <b className="num">{share(c.inside, c.of)}</b></span>)} of past days.</p>
      <Note>
        This says how much is left to move, not which way, and it is no signal to trade. Option premiums were not tested and may have moved already. On past days this formula was not proven better than simply raising or lowering the 9:15 number by how much today has moved.
        Past days are {d.counted_from} to {d.fitted_to}.
        {d.final && " Updates stop at 15:00."}
        {d.locked_from && ` Prices from ${d.locked_from} are held back: they are read here only as inputs, never to fit or count.`}
      </Note>
    </div>
  );
}

/** The forecast during the session, from today's bars. It asks ICICI, so it starts only when asked to. */
export function DuringDay() {
  const [on, setOn] = useState(false);
  const { data, error } = useReading(on);
  return (
    <section className="panel space-y-4" aria-label="During the day">
      <h2 className="panel-title">During the day</h2>
      {!on && (
        <div className="space-y-2">
          <button type="button" className="btn-primary" onClick={() => setOn(true)}>Read today so far</button>
          <p className="hint">Updates every 5 minutes from 9:20 to 15:00 with today&apos;s bars from ICICI. On past days this was closer than keeping the 9:15 number, but not proven better than a simple rule that also looks at today&apos;s move.</p>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data ? <Answer data={data} /> : on && !error && <p className="hint" role="status">Reading today&apos;s bars. This can take a minute.</p>}
    </section>
  );
}
