"use client";

import { useState } from "react";

/** Both halves stay mounted, so switching tabs keeps what was typed. */
export function PropSimTabs({ firm, own }: { firm: React.ReactNode; own: React.ReactNode }) {
  const [tab, setTab] = useState<"firm" | "own">("firm");
  const button = (id: "firm" | "own", label: string) => (
    <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? "btn-primary" : "btn"} onClick={() => setTab(id)}>
      {label}
    </button>
  );
  return (
    <>
      <div role="tablist" className="mb-5 flex flex-wrap gap-2">
        {button("firm", "Firm accounts")}
        {button("own", "Your own rules")}
      </div>
      <div role="tabpanel" hidden={tab !== "firm"}>{firm}</div>
      <div role="tabpanel" hidden={tab !== "own"}>{own}</div>
    </>
  );
}
