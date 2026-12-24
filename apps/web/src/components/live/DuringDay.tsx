"use client";

import { useState } from "react";
import type { Intraday } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { ExpiryWarning, Levels, share } from "./MorningCard";
import { NewerDays } from "./NewerDays";
import { price } from "./PriceChart";
import { useReading } from "./useReading";

const HEADLINE = { calmer: "Today is running calmer than expected", usual: "Today is running about as expected", hotter: "Today is running hotter than expected" };
function Answer({ data: d }: { data: Intraday }) {
  return (
    <div className="space-y-3">
      <p className="text-[22px] font-semibold leading-snug">{HEADLINE[d.label]}. From here, one standard deviation to the close is {price(d.sd_points)} points ({pct01(d.sd, 2)}).</p>
      {d.stale && <p className="text-[15px] font-medium text-caution">The stored data ends on {d.data_to}. If NSE traded after that, download it first, or this reading is wrong.</p>}
      <ExpiryWarning date={d.date} />
      <NewerDays passed={false}>
        Updating through the day was no better than keeping the 9:15 number. The levels below were still reached about as often as said.
      </NewerDays>
      <p className="text-[15px] text-dim">As at {d.as_at} IST on {d.date}: Nifty {price(d.price)}, from an open of {price(d.open)}.</p>
      <p className="text-[15.5px]">The rest of the day is expected to move <b className="num">{d.reading.toFixed(2)}×</b> what 9:15 expected. After readings like this, it moved <b className="num">{d.followed.moved.toFixed(2)}×</b> over {d.followed.days} past days.</p>
      <Levels levels={d.levels} at={d.price} name="Now" />
      <p className="text-[15.5px]">{d.closes.map((c, i) => <span key={c.sd}>{i ? ", and within " : "From this time of day, the close stayed within "}{c.sd} SD of the price on <b className="num">{share(c.inside, c.of)}</b></span>)} of past days.</p>
      <Note>
        This says how much is left to move, not which way, and it is no signal to trade. Option premiums were not tested and may have moved already.
        Past days are {d.counted_from} to {d.fitted_to}.
        {d.final && " Updates stop at 15:00."}
        {d.locked_from && ` Prices from ${d.locked_from} are held back: they are read here only as inputs, never to fit or count.`}
      </Note>
    </div>
  );
}

/** The forecast during the session, from today's bars. It asks ICICI, so it starts only when asked to. */
export function DuringDay({ shared }: { shared?: { data?: Intraday; error?: string } }) {
  const [asked, setOn] = useState(false);
  const own = useReading<Intraday>("/api/markets/morning/now", asked && !shared);
  const on = asked || !!shared;
  const { data, error } = shared ?? own;
  return (
    <section className="panel space-y-4" aria-label="During the day">
      <h2 className="panel-title">During the day</h2>
      {!on && (
        <div className="space-y-2">
          <button type="button" className="btn-primary" onClick={() => setOn(true)}>Read today so far</button>
          <p className="hint">Updates every 5 minutes from 9:20 to 15:00 with today&apos;s bars from ICICI. On newer days it was no better than keeping the 9:15 number, though its levels held.</p>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data ? <Answer data={data} /> : on && !error && <p className="hint" role="status">Reading today&apos;s bars. This can take a minute.</p>}
    </section>
  );
}
