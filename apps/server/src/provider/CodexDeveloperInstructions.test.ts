import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  it("only routes browser work to preview when the thread has browser access", () => {
    for (const browser of [false, true]) {
      const context = buildCodexAdditionalContext({ model: "test" }, { browser, device: true });
      const instructions = Object.values(context)
        .map((entry) => entry.value)
        .join("\n");

      NodeAssert.equal(instructions.includes("preview_*"), browser);
      NodeAssert.equal(instructions.includes("preview_status"), browser);
      NodeAssert.equal(instructions.includes("preview tools only"), false);
      NodeAssert.ok(instructions.includes("html_preview"));
      NodeAssert.ok(instructions.includes("device_list"));
    }
  });

  it("keeps every entry within Codex's per-entry cap with browser and device tools", () => {
    const context = buildCodexAdditionalContext(
      { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
      { browser: true, device: true },
    );

    for (const [key, entry] of Object.entries(context)) {
      // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
      const bytes = Buffer.byteLength(entry.value, "utf8");
      const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
      NodeAssert.ok(
        bytes <= limit,
        `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
      );
    }
  });
});
