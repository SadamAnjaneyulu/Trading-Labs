import type { NextConfig } from "next";

const config: NextConfig = {
  // Vercel builds its own output; standalone is for the Docker image.
  ...(process.env.VERCEL ? {} : { output: "standalone" as const }),
  outputFileTracingIncludes: { "/app/demo": ["./demo/*"] },
  poweredByHeader: false,
  // Vercel caps a request at 4.5 MB whatever this says; market data CSVs go straight to the bucket instead.
  experimental: { serverActions: { bodySizeLimit: "24mb" } },
};

export default config;
