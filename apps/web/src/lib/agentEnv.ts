import "server-only";

export function agentEnv() {
  return {
    GROQ_API_KEY: process.env.GROQ_API_KEY?.trim(),
    GEMINI_API_KEY: process.env.GEMINI_API_KEY?.trim(),
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID?.trim(),
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN?.trim(),
    SAMBANOVA_API_KEY: process.env.SAMBANOVA_API_KEY?.trim(),
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY?.trim(),
  };
}
