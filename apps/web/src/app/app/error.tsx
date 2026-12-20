"use client";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="panel max-w-xl">
      <h1 className="text-xl font-semibold">This page stopped working</h1>
      <p className="mt-2 text-dim">
        The request did not finish. It may have been too large or the connection dropped. Your saved data is safe.
      </p>
      {error.digest && <p className="hint mt-2">Reference: {error.digest}</p>}
      <button type="button" className="btn-primary mt-4" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
