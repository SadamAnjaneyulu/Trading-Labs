import type { NextConfig } from "next";

const config: NextConfig = {
  // Vercel builds its own output; standalone is for the Docker image.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  poweredByHeader: false,
  // Addresses from before the Markets section, so old bookmarks and links still open.
  redirects: async () => [
    { source: "/app/markets/forecast", destination: "/app/markets/garch", permanent: false },
    { source: "/app/charts", has: [{ type: "query", key: "kind", value: "iv" }], destination: "/app/markets/past?show=iv", permanent: false },
    { source: "/app/charts", has: [{ type: "query", key: "kind", value: "depth" }], destination: "/app/markets/past?show=book", permanent: false },
    { source: "/app/charts", destination: "/app/markets", permanent: false },
    { source: "/app/crypto", destination: "/app/markets/book?at=crypto:BTC", permanent: false },
  ],
  // Vercel caps a request at 4.5 MB whatever this says; market data CSVs go straight to the bucket instead.
  experimental: { serverActions: { bodySizeLimit: "24mb" } },
};

export default config;
