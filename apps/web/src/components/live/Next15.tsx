"use client";

import { useEffect, useReducer, useState } from "react";
import type { Next15 as Reading } from "@/lib/engine";
import { pct01 } from "@/lib/format";
import { ErrorNote, Note } from "../ui";
import { ExpiryWarning, share } from "./MorningCard";
import { NewerDays } from "./NewerDays";
import { price } from "./PriceChart";
import { useReading } from "./useReading";

const whole = (p: number) => Math.round(p * 100);

/** True once that moment has passed, also while the panel just sits open after the last read. */
function usePassed(at: number) {
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const wait = at - Date.now();
    if (wait < 0) return;
    const timer = setTimeout(again, wait + 1000);
    return () => clearTimeout(timer);
  }, [at]);
  return Date.now() > at;
}

function Answer({ data: d }: { data: Reading }) {
  const up = whole(d.up.chance);
  const over = usePassed(Date.parse(`${d.date}T${d.until}:00+05:30`));
  return (
    <div className="space-y-3">
      <p className="text-[15px] text-dim">For {d.as_at} to {d.until} IST on {d.date}. Nifty {price(d.price)} at {d.as_at}.</p>
      {over && <p className="text-[15px] font-medium text-caution">These 15 minutes are over.{d.final ? " That was the last reading of the day." : " A newer reading has not arrived."}</p>}
      {d.stale && <p className="text-[15px] font-medium text-caution">The stored data ends on {d.data_to}. If NSE traded after that, download it first, or this reading is wrong.</p>}
      <ExpiryWarning date={d.date} />
      <p className="text-[22px] font-semibold leading-snug">One standard deviation is {price(d.sd_points)} points ({pct01(d.sd, 2)}).</p>
      <NewerDays passed>The size was closer than both simple rules, and 74% of moves ended within 1 SD against 73% said.</NewerDays>
      <p className="text-[15.5px]">Up {up}%, down {100 - up}%.</p>
      <NewerDays passed={false}>Do not use the up or down chance: on average it said 52% up and 50% happened.</NewerDays>
      <p className="text-[15.5px]">That size is <b className="num">{d.against_usual.toFixed(2)}×</b> what is usual at this time of day. At this time on past days Nifty ended higher <b className="num">{whole(d.up.usually)}%</b> of the time.</p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Range at {d.until}</th><th className="text-right">From</th><th className="text-right">To</th><th className="text-right">Ended inside on past days</th></tr></thead>
          <tbody>
            {d.ranges.map((r) => (
              <tr key={r.sd}>
                <td>{r.sd} SD</td>
                <td className="num text-right font-semibold">{price(r.low)}</td>
                <td className="num text-right font-semibold">{price(r.high)}</td>
                <td className="num text-right">{share(r.inside, r.of)} <span className="text-mute">{r.inside} of {r.of}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[15.5px]">How far to trust up or down: over {d.up.days} past days, when it gave its highest chances of up (about {whole(d.up.high.said)}%), Nifty ended higher <b className="num">{whole(d.up.high.happened)}%</b> of the time. When it gave its lowest (about {whole(d.up.low.said)}%), <b className="num">{whole(d.up.low.happened)}%</b>.</p>
      <Note>
        The up or down chance is shown for reference only. It is not a signal to trade.
        It does not say whether these 15 minutes will run one way or chop: that was tested and did no better than luck.
        The range is where Nifty may be at {d.until}, not the highest or lowest it may touch before then.
        Past days are {d.counted_from} to {d.fitted_to}.
        {d.locked_from && ` Prices from ${d.locked_from} are held back: they are read here only as inputs, never to fit or count.`}
      </Note>
    </div>
  );
}

/** Up or down and how far, for the next 15 minutes. It asks ICICI, so it starts only when asked to. */
export function Next15({ shared }: { shared?: { data?: Reading; error?: string } }) {
  const [asked, setOn] = useState(false);
  const own = useReading<Reading>("/api/markets/next15", asked && !shared);
  const on = asked || !!shared;
  const { data, error } = shared ?? own;
  return (
    <section className="panel space-y-4" aria-label="Next 15 minutes">
      <h2 className="panel-title">Next 15 minutes</h2>
      {!on && (
        <div className="space-y-2">
          <button type="button" className="btn-primary" onClick={() => setOn(true)}>Read the next 15 minutes</button>
          <p className="hint">The chance of up or down and how far Nifty can move, every 5 minutes from 9:30 to 15:00 with today&apos;s bars from ICICI. The size held on newer days. The up or down chance did not.</p>
        </div>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      {data ? <Answer data={data} /> : on && !error && <p className="hint" role="status">Reading today&apos;s bars. This can take a minute.</p>}
    </section>
  );
}
