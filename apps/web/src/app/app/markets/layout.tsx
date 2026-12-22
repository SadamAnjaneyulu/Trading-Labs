import { Suspense } from "react";
import { MarketDesk } from "@/components/MarketDesk";

export default function MarketsLayout({ children }: { children: React.ReactNode }) {
  return <Suspense><MarketDesk>{children}</MarketDesk></Suspense>;
}
