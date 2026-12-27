/** Shown the moment a link is pressed, while the server is still putting the page together. */
export default function Loading() {
  return (
    <div data-loading role="status" className="space-y-6">
      <span className="sr-only">Loading the page</span>
      <div aria-hidden className="space-y-2 border-b border-line pb-5">
        <div className="skeleton h-8 w-52 rounded-[7px]" />
        <div className="skeleton h-4 w-80 max-w-full rounded-[5px]" />
      </div>
      <div aria-hidden className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="skeleton h-20 rounded-[9px]" />
        <div className="skeleton h-20 rounded-[9px]" />
        <div className="skeleton h-20 rounded-[9px]" />
        <div className="skeleton h-20 rounded-[9px]" />
      </div>
      <div aria-hidden className="skeleton h-64 rounded-[10px]" />
    </div>
  );
}
