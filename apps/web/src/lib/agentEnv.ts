import "server-only";

export function agentEnv() {
  return {
    GROQ_API_KEY: process.env.GROQ_API_KEY?.trim(),
    NVIDIA_API_KEY: process.env.NVIDIA_API_KEY?.trim(),
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID?.trim(),
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN?.trim(),
  };
}
