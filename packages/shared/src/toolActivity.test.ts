import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  commandNotificationLabel,
  fileChangeOperation,
  mergeToolActivityData,
  skillUse,
  truncatedCommandNotificationPrefix,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it.each([
    [
      "Claude's Skill tool",
      { type: "dynamic_tool", toolName: "Skill", input: { skill: "commit" } },
    ],
    [
      "Muse's read_skill tool",
      { type: "dynamic_tool", toolName: "read_skill", input: { name: "commit" } },
    ],
    [
      "a read tool on SKILL.md",
      {
        type: "dynamic_tool",
        toolName: "read",
        input: { path: "C:\\Users\\me\\.agents\\skills\\commit\\SKILL.md" },
      },
    ],
    [
      "a shell read of SKILL.md",
      {
        type: "command_execution",
        input: `"C:\\pwsh.exe" -NoProfile -Command "Get-Content 'C:/me/skills/commit/SKILL.md' -Encoding UTF8 | Select-Object -First 80"`,
      },
    ],
    [
      "a wrapped sed read",
      {
        type: "command_execution",
        input: "/bin/zsh -lc \"sed -n '1,200p' ~/.agents/skills/commit/SKILL.md\"",
      },
    ],
  ])("recognizes a skill load from %s", (_source, item) => {
    expect(skillUse(item)).toMatchObject({ skills: [{ name: "commit" }], exclusive: true });
  });

  it("keeps a command that also does other work while naming the skills it read", () => {
    expect(
      skillUse({
        type: "command_execution",
        input:
          "pwsh -Command 'Get-Content \"C:/my skills/unslop/SKILL.md\"; Get-Content C:/s/tdd/SKILL.md\nscp host:/a.txt .'",
      }),
    ).toEqual({
      skills: [
        { name: "unslop", path: "C:/my skills/unslop/SKILL.md" },
        { name: "tdd", path: "C:/s/tdd/SKILL.md" },
      ],
      exclusive: false,
    });
  });

  it.each([
    [
      "a search of skill files",
      { type: "command_execution", input: "rg -n commit skills/commit/SKILL.md" },
    ],
    [
      "a read of another file",
      { type: "dynamic_tool", toolName: "Read", input: { file_path: "src/SKILL.md.ts" } },
    ],
    [
      "an edit of SKILL.md",
      { type: "dynamic_tool", toolName: "Edit", input: { file_path: "skills/commit/SKILL.md" } },
    ],
  ])("ignores %s", (_source, item) => {
    expect(skillUse(item)).toBeUndefined();
  });

  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it("parses only single-command notifications and rejects multi-command summaries", () => {
    const command = (summary: string) => ({ source: { kind: "command" as const }, summary });

    for (const summary of [
      'Command "npm test" and command "npm run lint" finished',
      'Command "npm test" failed (exit 1) and command "npm run lint" finished',
      'Command "a" failed (exit 1), command was stopped (exit -15) and command "c" finished',
    ]) {
      expect(commandNotificationLabel(command(summary))).toBeUndefined();
      expect(truncatedCommandNotificationPrefix(command(summary))).toBeUndefined();
    }

    expect(commandNotificationLabel(command('Command "echo "a" and command" finished'))).toEqual({
      label: 'Command "echo "a" and command',
      command: 'echo "a" and command',
      suffix: '" finished',
    });
    expect(
      truncatedCommandNotificationPrefix(command('Command "pnpm test --filter…" failed (exit -1)')),
    ).toBe("pnpm test --filter");

    const counted = (commandCount: number) => ({
      source: { kind: "command" as const, commandCount },
      summary: 'Command "alpha" and command "beta…" finished',
    });
    expect(commandNotificationLabel(counted(1))?.suffix).toBe('" finished');
    expect(truncatedCommandNotificationPrefix(counted(1))).toBe('alpha" and command "beta');
    expect(commandNotificationLabel(counted(2))).toBeUndefined();
  });

  it("maps OpenCode 2 single-file patch statuses and leaves multi-file changes undefined", () => {
    const fileChange = (
      extra: Pick<
        Extract<OrchestrationV2TurnItem, { type: "file_change" }>,
        "operation" | "changes"
      >,
    ): Extract<OrchestrationV2TurnItem, { type: "file_change" }> => ({
      id: TurnItemId.make("patch-item"),
      threadId: ThreadId.make("thread"),
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: "patch",
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-12-16T00:00:00Z"),
      type: "file_change",
      fileName: "sample.txt",
      ...extra,
    });

    expect(
      fileChangeOperation(
        fileChange({ operation: "create", changes: [{ operation: "added", path: "sample.txt" }] }),
      ),
    ).toBe("create");
    expect(
      fileChangeOperation(
        fileChange({ operation: "edit", changes: [{ operation: "modified", path: "sample.txt" }] }),
      ),
    ).toBe("edit");
    expect(
      fileChangeOperation(
        fileChange({
          operation: "delete",
          changes: [{ operation: "deleted", path: "sample.txt" }],
        }),
      ),
    ).toBe("delete");
    expect(
      fileChangeOperation(
        fileChange({
          changes: [{ operation: "modified", path: "new.txt", oldPath: "old.txt" }],
        }),
      ),
    ).toBe("move");
    expect(
      fileChangeOperation(
        fileChange({
          operation: "edit",
          changes: [
            { operation: "modified", path: "a.ts" },
            { operation: "added", path: "b.ts" },
          ],
        }),
      ),
    ).toBeUndefined();
  });
});
