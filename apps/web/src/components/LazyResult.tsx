"use client";

/**
 * The tables and charts of a chat answer. Their code is large and most pages show no answer, so it is fetched only
 * when a chat is on screen, and not with every page.
 */
import { memo, useEffect, useState } from "react";
import type { ToolResultView } from "./ResearchResults";

let View: typeof ToolResultView | null = null;
export const loadResults = () => import("./ResearchResults").then((m) => (View = m.ToolResultView));

type Props = React.ComponentProps<typeof ToolResultView>;

/** Not redrawn for every few words of the answer above it. */
export const Result = memo(function Result(props: Props) {
  // Read at the first draw: if the code arrives between that draw and the effect, the effect must still redraw.
  const [state, setState] = useState<"loading" | "ready" | "failed">(() => (View ? "ready" : "loading"));
  useEffect(() => {
    if (state === "loading") loadResults().then(() => setState("ready"), () => setState("failed"));
  }, [state]);
  if (View) return <View {...props} />;
  return state === "failed" ? (
    <p role="alert" className="mt-2 text-[14.5px] text-loss">The tables and charts did not load. Reload the page.</p>
  ) : (
    <p role="status" className="hint mt-2">Loading the tables and charts</p>
  );
});
