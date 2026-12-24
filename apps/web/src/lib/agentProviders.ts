export const PROVIDER_NAMES = { groq: "Groq", gemini: "Gemini Flash", gemini_lite: "Gemini Flash-Lite",
  /** No longer used. Old chats still name it. */
  nvidia: "NVIDIA NIM", cloudflare: "Cloudflare Workers AI", groq_small: "Groq (smaller backup model)" } as const;
export type Provider = keyof typeof PROVIDER_NAMES;
