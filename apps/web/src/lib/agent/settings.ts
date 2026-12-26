/** Pinned settings. Change them only on purpose, since they decide how the agent behaves. Pure. */
export const AI_SETTINGS = {
  groqModel: "openai/gpt-oss-120b",
  /** Used only when the main models are out of quota: Groq counts each model's allowance separately. */
  groqSmallModel: "openai/gpt-oss-20b",
  /** Free Gemini models. Google uses free plan prompts to improve its products. */
  geminiModel: "gemini-3.8-flash",
  geminiLiteModel: "gemini-3.5-flash-lite",
  /** Gemini allows far more per minute, so it gets more of the conversation. Its thinking counts as output. */
  geminiRequestTokens: 24_000,
  geminiOutputTokens: 4_000,
  cloudflareModel: "@cf/openai/gpt-oss-120b",
  /** The same model as Groq's main one, so a question that moves over is read the same way. */
  sambanovaModel: "gpt-oss-120b",
  /** OpenRouter's router over its free models: it picks one that takes the tools sent. */
  openrouterModel: "openrouter/free",
  temperature: 0.2,
  reasoningEffort: "low" as const,
  maxOutputTokens: 2000,
  /** Groq's free plan allows 8K tokens a minute per model and refuses any single request above that. */
  requestTokens: 7_700,
  /** What the chat may send before each provider's own token budget cuts it (agentTokens.ts fitMessages): Gemini takes far more than Groq. */
  maxInputChars: 24_000,
  maxMessages: 24,
  /** Model calls per question, tool rounds included. Each one uses one free request. */
  maxSteps: 10,
  maxToolChars: 4_000,
  timeoutMs: 35_000,
  /** Google's free Flash model is often overloaded and then hangs. A good answer takes a few seconds. */
  geminiTimeoutMs: 20_000,
  /** One question, tools and waits included. The route may run for 300 seconds. */
  questionBudgetMs: 270_000,
  /** Below this much time left, the next model call must answer in words. */
  wrapUpMs: 45_000,
  /** Longest wait for a per minute limit to clear. A longer one is a daily limit. */
  maxWaitMs: 65_000,
};