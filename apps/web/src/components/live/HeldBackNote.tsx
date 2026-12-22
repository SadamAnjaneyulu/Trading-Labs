/** Says loudly when a forecast stops well before today because later days are held back for a test. */
export function HeldBack({ last, from }: { last: string; from: string | null | undefined }) {
  const days = Math.floor((Date.now() - Date.parse(last + "T00:00:00Z")) / 86_400_000);
  if (!from || !(days > 4)) return null;
  return (
    <p className="text-[15px] font-medium text-caution">
      This is not about the next trading day. It stops on {last}, {days} days ago, because days from {from} are held back to test your ideas on.
    </p>
  );
}
