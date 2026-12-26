/** Desk admins (ADMIN_EMAILS, comma separated). Only they may use the agent, API keys and data uploads. */
export function isAdminEmail(email: string | null | undefined): boolean {
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  return !!email && admins.includes(email.toLowerCase());
}

/** The in app agent has a model to talk to. */
export function agentReady(): boolean {
  return Boolean(process.env.GROQ_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim() ||
    (process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim()) ||
    process.env.SAMBANOVA_API_KEY?.trim() || process.env.OPENROUTER_API_KEY?.trim());
}
