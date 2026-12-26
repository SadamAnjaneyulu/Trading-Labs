export const PROVIDER_NAMES = { groq: "Groq", gemini: "Gemini Flash", gemini_lite: "Gemini Flash-Lite",
  /** No longer used. Old chats still name it. */
  nvidia: "NVIDIA NIM", cloudflare: "Cloudflare Workers AI", sambanova: "SambaNova", openrouter: "OpenRouter free models", groq_small: "Groq (smaller backup model)" } as const;
/** The name to show. An answer saved by a newer or older version of the site may name one this page does not know. */
export const providerName = (p: string) => (PROVIDER_NAMES as Record<string, string>)[p] ?? "an AI model";
export type Provider = keyof typeof PROVIDER_NAMES;
