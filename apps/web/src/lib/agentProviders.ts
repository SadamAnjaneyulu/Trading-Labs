export const PROVIDER_NAMES = { groq: "Groq", nvidia: "NVIDIA NIM", cloudflare: "Cloudflare Workers AI", groq_small: "Groq (smaller backup model)" } as const;
export type Provider = keyof typeof PROVIDER_NAMES;
