/**
 * Tool errors are written for a model: "call test_idea again", "ask the user". This keeps only the sentences a person
 * can use, so nobody has to have a model explain them. Pure.
 */
const FOR_THE_MODEL = /\b(call|ask|tell|offer|look it up|say so|say that|do not|never|params|template|if the user|if they|list_market_data|[a-z]+_[a-z_]+)\b/i;

export function plainError(message: string, otherwise = "The desk could not read this test."): string {
  const kept = message.split(/(?<=[.?!])\s+|\n/).filter((s) => s.trim() && !/^nothing ran\.?$/i.test(s.trim()) && !FOR_THE_MODEL.test(s));
  return kept.join(" ").trim() || otherwise;
}
