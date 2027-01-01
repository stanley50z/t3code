/** Reads the Settings textarea: one phrase per line, trimmed, without blanks or repeats. */
export function parseQuickPhrases(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.trim()))].filter(Boolean);
}
