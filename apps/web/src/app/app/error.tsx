"use client";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="panel max-w-xl">
      <h1 className="text-heading font-semibold">This page could not load</h1>
      <p className="mt-2 leading-relaxed text-dim">
        The request did not finish. It may have been too large, or the connection dropped. Your saved data is safe, so trying again is fine.
      </p>
      {error.digest && <p className="hint num mt-3">Reference {error.digest}</p>}
      <button type="button" className="btn-primary mt-5" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
