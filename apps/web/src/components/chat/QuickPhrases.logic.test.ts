import { describe, expect, it } from "vite-plus/test";

import { parseQuickPhrases } from "./QuickPhrases.logic";

describe("parseQuickPhrases", () => {
  it("keeps one trimmed phrase per line and drops blanks and repeats", () => {
    expect(parseQuickPhrases("  yes, continue \n\n\r\nexplain\nyes, continue\n")).toEqual([
      "yes, continue",
      "explain",
    ]);
  });
});
