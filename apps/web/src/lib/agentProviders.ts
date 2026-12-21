export const PROVIDER_NAMES = { groq: "Groq", nvidia: "NVIDIA NIM", cloudflare: "Cloudflare Workers AI" } as const;
export type Provider = keyof typeof PROVIDER_NAMES;
