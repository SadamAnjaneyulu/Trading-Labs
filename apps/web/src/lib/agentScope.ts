/**
 * What the agent says when a message has nothing to do with the desk. The model makes that call, and answers
 * OUT_OF_SCOPE. There is no keyword filter in front of it: one used to refuse real requests ("BTCUSD 5 minute
 * returns, any bias?") and answers to the agent's own questions ("B", "2024-12-31"). Only desk admins can reach the agent.
 */
export const SCOPE_REPLY = "I can help with markets and Trading Labs. Ask about an instrument, market data, a strategy, a backtest, options, prop rules, or paper trading.";
