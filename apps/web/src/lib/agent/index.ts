/** The Trading Labs desk agent. See loop.ts for its five stages. */
export { runAgent, firstDecision, type Decision } from "./loop";
export { readImage, readPaper } from "./read";
export { configured } from "./providers";
export { AI_SETTINGS } from "./settings";
export { SYSTEM_PROMPT, TOOLS } from "./prompt";
export { trimHistory } from "./memory";
export { AGENT_TOOLS } from "./skills";
export { cardReviewer, type CardReviewer } from "./review";
export { FROM_WORDS, MODELS_DOWN, NO_VOLATILITY_FILTER, NOTHING_RAN, NUDGE, NUDGE_CARD, needsNoModel } from "./gates";
export type { AgentLive, AgentReply, AgentStep, ChatMessage, Provider, ToolOutput, ToolRunner } from "./types";
