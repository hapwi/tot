import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { includeProjectBotCompletions } from "./ProjectBotCompletionProjection.ts";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

it("recovers an old pending request and its exact completed worker after the history window moves", async () => {
  const threadId = "tot-project-bot:calendar";
  const now = DateTime.makeUnsafe("2026-11-22T20:00:00Z");
  const message = (id: string, runId: string, fields = {}) =>
    ({ id, runId, threadId, createdAt: now, ...fields }) as OrchestrationV2ThreadProjection["messages"][number];
  const input = message("original-input", "old-parent", { role: "user" });
  const wake = message("report-input", "report-run", {
    role: "user",
    delegatedCompletion: { parentRunId: "old-parent", generation: 1, taskIds: ["exact-task"] },
  });
  const reply = message("report-reply", "report-run", { role: "assistant", text: "The calendar changes are ready." });
  const parent = { id: "old-parent", ordinal: 1, userMessageId: input.id };
  const report = { id: "report-run", ordinal: 2, userMessageId: wake.id };
  const task = { id: "exact-task", runId: parent.id, status: "completed", result: "Verified in the preview." };
  const bounded = {
    thread: { id: threadId },
    runs: [],
    messages: [message("new-unrelated-input", "new-run")],
    subagents: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const read: ThreadManagementServiceShape["getThreadRecords"] = (id, fields, filter) => {
    expect(id).toBe(threadId);
    if (filter?.delegatedCompletionOnly) {
      expect(filter?.messageLimit).toBe(32);
      return Effect.succeed({ ...bounded, messages: [wake] });
    }
    if (filter?.messageIds?.includes(input.id) && filter.messageRoles?.includes("user"))
      return Effect.succeed({ ...bounded, messages: [input] });
    if (filter?.delegatedCompletionParentRunIds) {
      expect(filter.delegatedCompletionParentRunIds).toEqual([parent.id]);
      return Effect.succeed({ ...bounded, messages: [wake] });
    }
    if (fields.includes("subagents")) {
      expect(filter?.subagentIds).toEqual([task.id]);
      expect(filter?.runIds).toEqual([parent.id, report.id]);
      return Effect.succeed({ ...bounded, runs: [parent, report], subagents: [task] } as unknown as OrchestrationV2ThreadProjection);
    }
    if (filter?.messageRoles?.includes("assistant"))
      return Effect.succeed({ ...bounded, messages: [reply] });
    expect(filter?.messageIds).toEqual([input.id, wake.id]);
    return Effect.succeed({ ...bounded, messages: [input, wake] });
  };
  const restored = await Effect.runPromise(includeProjectBotCompletions(bounded, bounded, read, [input.id]));
  expect(restored.runs).toEqual([parent, report]);
  expect(restored.subagents).toEqual([task]);
  expect(restored.messages).toContainEqual(reply);
  expect(restored.messages).toContainEqual(input);
  expect(restored.messages).toContainEqual(wake);

  const activeWake = await Effect.runPromise(includeProjectBotCompletions(
    bounded, bounded, read,
  ));
  expect(activeWake.messages).toEqual(restored.messages);

  const interim = message("worker-question", "worker-question-run", {
    role: "user", createdBy: "agent", creationSource: "mcp", senderThreadId: "calendar-worker",
    notification: { source: { kind: "delegated_task", taskIds: [task.id] }, outcome: "updated", summary: "Worker message" },
  });
  const fromInterim = await Effect.runPromise(includeProjectBotCompletions(
    { ...bounded, messages: [interim] }, { ...bounded, messages: [interim] },
    (id, fields, filter) => {
      if (fields.length === 1 && fields[0] === "subagents") {
        expect(id).toBe(threadId);
        expect(filter?.subagentIds).toEqual([task.id]);
        return Effect.succeed({ ...bounded, subagents: [task] } as unknown as OrchestrationV2ThreadProjection);
      }
      return read(id, fields, filter);
    },
  ));
  expect(fromInterim.runs).toContainEqual(parent);
  expect(fromInterim.subagents).toEqual([task]);
  expect(fromInterim.messages).toContainEqual(input);
});
