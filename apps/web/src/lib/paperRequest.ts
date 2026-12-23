/** The two parts of the paper reader that the browser needs. They live apart so a page does not download the reader's checks. */
import type { PaperVersion } from "./researchPaper";

export const MAX_PAPER_CHARS = 400_000;

/** The rule in full, sent as the user's own message when they pick a version. */
export const testRequest = (paper: string, v: PaperVersion) =>
  `Test this rule from the paper "${paper}": ${v.market}, ${v.bar} bars. Entry: ${v.entry}. Exit: ${v.exit}.`;
