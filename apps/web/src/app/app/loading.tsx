/** Shown the moment a link is pressed, while the server is still putting the page together. */
export default function Loading() {
  return (
    <div data-loading role="status" className="space-y-6 motion-safe:animate-pulse">
      <span className="sr-only">Loading the page</span>
      <div aria-hidden className="h-7 w-48 rounded-[6px] bg-raise" />
      <div aria-hidden className="h-24 rounded-[8px] bg-raise" />
      <div aria-hidden className="h-64 rounded-[8px] bg-raise" />
    </div>
  );
}
