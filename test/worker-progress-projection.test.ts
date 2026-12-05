import test from "node:test";
import assert from "node:assert/strict";
import { workerProgressDescription, workerProgressStatus } from "../backend/apps/server/src/orchestration-v2/workerProgress.ts";

test("worker progress uses provider outcome and safe command categories without exposing arguments", () => {
  type TurnItem = Parameters<typeof workerProgressDescription>[0];
  const fixtures: [Partial<TurnItem>, string, string | null, string][] = [
    [{ type: "command_execution", input: "/bin/bash -lc 'cargo test PRIVATE_ARGUMENT'", status: "completed", exitCode: 2 }, "Run checks", "Exit code 2", "failed"],
    [{ type: "command_execution", input: "rg PRIVATE_PATTERN PRIVATE_PATH", status: "completed", exitCode: 0 }, "File search", "Exit code 0", "completed"],
    [{ type: "command_execution", input: "git PRIVATE_ARGUMENT", status: "interrupted", exitCode: 130 }, "Git command", "Exit code 130", "interrupted"],
    [{ type: "dynamic_tool", toolName: "Bash", input: { command: "python PRIVATE_SCRIPT" }, status: "failed" }, "Run script", null, "failed"],
    [{ type: "dynamic_tool", toolName: "Read", input: { file_path: "PRIVATE_PATH" }, status: "completed" }, "File read", null, "completed"],
    [{ type: "dynamic_tool", toolName: "PRIVATE_TOOL", input: "PRIVATE_INPUT", status: "completed" }, "Tool call", null, "completed"],
  ];
  for (const [fixture, title, detail, status] of fixtures) {
    const item = { ...fixture, output: "PRIVATE_OUTPUT" } as TurnItem;
    assert.deepEqual(workerProgressDescription(item), { title, detail });
    assert.equal(workerProgressStatus(item), status);
  }
});
