import { BookStudy } from "@/components/BookStudy";
import { OrderBook } from "@/components/OrderBook";
import { PageHeader } from "@/components/ui";

// The history test downloads up to 120 daily files.
export const maxDuration = 300;
export const metadata = { title: "Crypto order book" };

export default function Crypto() {
  return (
    <>
      <PageHeader section="Data" title="Crypto order book">
        Binance&rsquo;s level 2 book, live and free, straight to your browser. See where size waits, how it leans, and whether that says anything about the next move.
      </PageHeader>
      <div className="space-y-5">
        <OrderBook />
        <BookStudy />
      </div>
    </>
  );
}
