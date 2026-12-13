import { RunId, ThreadId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { includeProjectBotAssignmentInputs, includeProjectBotCompletions } from "./ProjectBotCompletionProjection.ts";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

it.each(["mcp", "server", "question"] as const)(
  "recovers an old project-bot request for a %s worker notification outside bounded history", async (from) => {
  const threadId = ThreadId.make("tot-project-bot:calendar");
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
  const report: Partial<OrchestrationV2ThreadProjection["runs"][number]> = { id: wake.runId!, ordinal: 2, userMessageId: wake.id, threadId };
  const task = { id: "exact-task", runId: parent.id, status: "completed", result: "Verified in the preview." };
  const transfer = {
    id: "result-transfer", sourceThreadId: "calendar-worker", sourcePoint: { runId: "worker-run" },
  };
  const bounded = {
    thread: { id: threadId },
    runs: [],
    messages: [message("new-unrelated-input", "new-run")],
    subagents: [],
    contextTransfers: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const calls: string[] = [];
  const read: ThreadManagementServiceShape["getThreadRecords"] = (id, fields, filter) => {
    expect(id).toBe(threadId);
    if (filter?.delegatedCompletionOnly) {
      calls.push("recent handoffs");
      expect(filter?.messageLimit).toBe(32);
      return Effect.succeed({ ...bounded, messages: [wake] });
    }
    if (filter?.messageIds?.includes(input.id) && filter.messageRoles?.includes("user")) {
      calls.push("pending inputs");
      return Effect.succeed({ ...bounded, messages: [input] });
    }
    if (filter?.delegatedCompletionParentRunIds) {
      expect(filter.delegatedCompletionParentRunIds).toEqual([parent.id]);
      return Effect.succeed({ ...bounded, messages: [wake] });
    }
    if (fields.some(field => field === "subagents")) {
      expect(filter?.subagentIds).toEqual([task.id]);
      expect(filter?.runIds).toEqual([parent.id, report.id]);
      expect(filter?.subagentResultTargetRunIds).toEqual([parent.id]);
      return Effect.succeed({
        ...bounded, runs: [parent, report], subagents: [task], contextTransfers: [transfer],
      } as unknown as OrchestrationV2ThreadProjection);
    }
    if (filter?.messageRoles?.includes("assistant"))
      return Effect.succeed({ ...bounded, messages: [reply] });
    calls.push("missing inputs");
    expect(filter?.messageIds).toEqual([input.id]);
    return Effect.succeed({ ...bounded, messages: [input] });
  };
  const restored = await Effect.runPromise(includeProjectBotCompletions(bounded, bounded, read, [input.id], true));
  expect(restored.runs).toEqual([parent, report]);
  expect(restored.subagents).toEqual([task]);
  expect(restored.contextTransfers).toEqual([transfer]);
  expect(restored.messages).toContainEqual(reply);
  expect(restored.messages).toContainEqual(input);
  expect(restored.messages).toContainEqual(wake);
  expect(calls.splice(0)).toEqual(["pending inputs", "recent handoffs"]);

  const recovered = await Effect.runPromise(includeProjectBotCompletions(bounded, bounded, read, [], true));
  expect(recovered.messages).toEqual(restored.messages);
  expect(calls.splice(0)).toEqual(["recent handoffs", "missing inputs"]);

  const live = {
    ...bounded,
    messages: [wake],
    runs: [{ ...report, status: "running" }] as OrchestrationV2ThreadProjection["runs"],
  };
  const activeWake = await Effect.runPromise(includeProjectBotCompletions(
    live, bounded, read,
  ));
  expect(activeWake.messages).toEqual(restored.messages);

  const interim = message("worker-question", "worker-question-run", {
    role: "user", createdBy: "agent", creationSource: from === "question" ? "server" : from,
    ...(from === "question" ? {} : { senderThreadId: "calendar-worker" }),
    notification: {
      source: { kind: "delegated_task", taskIds: [task.id],
        ...(from === "question" ? { childThreadId: "calendar-worker" } : {}) },
      outcome: "updated", summary: "Worker message",
    },
  });
  const fromInterim = await Effect.runPromise(includeProjectBotCompletions(
    { ...bounded, messages: [interim], runs: [
      { ...report, id: interim.runId!, threadId, status: "running" },
    ] as OrchestrationV2ThreadProjection["runs"] },
    { ...bounded, messages: [interim] },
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

it("skips historical handoff reads for an ordinary project-bot tool call", async () => {
  const recent = {
    thread: { id: "tot-project-bot:calendar" },
    runs: [
      { id: "current-run", userMessageId: "current-input", status: "running" },
      { id: "old-report", status: "completed" },
    ],
    subagents: [],
    messages: [
      { id: "current-input", runId: "current-run" },
      {
        id: "old-handoff", runId: "old-report",
        delegatedCompletion: { parentRunId: "old-parent" },
      },
      {
        id: "old-worker-note", runId: "old-report", createdBy: "agent", creationSource: "mcp",
        senderThreadId: "calendar-worker", notification: { source: { kind: "delegated_task", taskIds: ["old-task"] } },
      },
    ],
  } as unknown as OrchestrationV2ThreadProjection;
  const read: ThreadManagementServiceShape["getThreadRecords"] = () => {
    throw new Error("An ordinary live turn should use its bounded projection");
  };
  const result = await Effect.runPromise(includeProjectBotCompletions(recent, recent, read));
  expect(result).toBe(recent);
});

it("restores exact ancestor inputs when a live report follows an older report outside bounded history", async () => {
  const threadId = ThreadId.make("tot-project-bot:calendar");
  const createdAt = DateTime.makeUnsafe("2026-11-22T20:00:00Z");
  const origin = { id: "origin", ordinal: 1, userMessageId: "original-input" };
  const first = { id: "first-report", ordinal: 2, userMessageId: "first-report-input" };
  const second = { id: "second-report", ordinal: 40, userMessageId: "second-report-input", status: "running" };
  const input = { id: origin.userMessageId, runId: origin.id, role: "user", createdAt };
  const report = (run: typeof first, taskId: string, senderThreadId: string) => ({
    id: run.userMessageId, runId: run.id, role: "user",
    createdAt: DateTime.add(createdAt, { seconds: run.ordinal }),
    createdBy: "agent", creationSource: "server", senderThreadId,
    notification: { source: { kind: "delegated_task", taskIds: [taskId] }, outcome: "updated" },
  });
  const messages = [input, report(first, "first-task", "worker-one"), report(second, "second-task", "worker-two")];
  const tasks = [
    { id: "first-task", runId: origin.id, threadId, origin: "app_owned", childThreadId: "worker-one" },
    { id: "second-task", runId: first.id, threadId, origin: "app_owned", childThreadId: "worker-two" },
  ];
  const bounded = {
    thread: { id: threadId }, runs: [second], messages: [messages[2]],
    subagents: [], contextTransfers: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const read: ThreadManagementServiceShape["getThreadRecords"] = (_, fields, filter) =>
    Effect.succeed({
      ...bounded,
      runs: fields.some(field => field === "runs") ? [origin, first, second].filter(row => filter?.runIds?.some(id => id === row.id)) : [],
      messages: fields.some(field => field === "messages") ? messages.filter(row => filter?.messageIds?.some(id => id === row.id)) : [],
      subagents: fields.some(field => field === "subagents") ? tasks.filter(row => filter?.subagentIds?.some(id => id === row.id)) : [],
    } as unknown as OrchestrationV2ThreadProjection);
  const recovered = await Effect.runPromise(includeProjectBotCompletions(bounded, bounded, read));
  expect(recovered.runs.map(row => row.id)).toEqual([origin.id, first.id, second.id]);
  expect(recovered.messages.map(row => row.id)).toEqual(messages.map(row => row.id));
  expect(recovered.subagents.map(row => row.id).sort()).toEqual(["first-task", "second-task"]);
});

it.each(["cross-project", "voice"])("recovers a steer on an exact %s assignment outside bounded history", async (route) => {
  const threadId = "tot-project-bot:pete";
  const createdAt = DateTime.makeUnsafe("2026-12-04T20:00:00Z");
  const input = {
    id: "assignment", runId: "pete-run", role: "user", createdAt,
    creationSource: "server",
    ...(route === "voice" ? { createdBy: "user", context: { totVoice: true } }
      : { createdBy: "agent", senderThreadId: "tot-project-bot:tot" }),
  };
  const wake = {
    id: "wake", runId: "result-run", role: "user", createdAt,
    delegatedCompletion: { parentRunId: input.runId, generation: 1, taskIds: ["worker-task"] },
  };
  const steer = { id: "subsequent-user-input", runId: wake.runId, role: "user", createdBy: "user", createdAt };
  const bounded = {
    thread: { id: threadId }, messages: [], runs: [], subagents: [], contextTransfers: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const read: ThreadManagementServiceShape["getThreadRecords"] = (id, fields, filter) => {
    expect(id).toBe(threadId);
    const messages = filter?.messageIds ? [input] : filter?.delegatedCompletionParentRunIds ? [wake] :
      filter?.messageRoles?.includes("user")
        ? [input, wake, steer].filter(message => filter.messageRunIds?.some(run => run === message.runId))
        : [];
    if (filter?.messageRunIds && filter.messageRoles?.includes("user"))
      expect(filter.messageLimit).toBe(2);
    const runs = fields.some(field => field === "runs") ? [
      { id: input.runId, ordinal: 1, userMessageId: input.id },
      { id: wake.runId, ordinal: 2, userMessageId: wake.id },
    ] : [];
    return Effect.succeed({ ...bounded, messages, runs } as unknown as OrchestrationV2ThreadProjection);
  };
  const recovered = await Effect.runPromise(includeProjectBotCompletions(
    bounded, bounded, read, [input.id] as unknown as OrchestrationV2ThreadProjection["messages"][number]["id"][],
  ));
  expect(recovered.messages).toContainEqual(steer);
});

it("recovers bounded canonical assignment inputs without copying internal worker text", async () => {
  await Effect.runPromise(Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs (
      thread_id TEXT, run_id TEXT PRIMARY KEY, ordinal INTEGER
    )`;
    const threadId = "tot-project-bot:site";
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES
      (${threadId}, 'too-old', 43), (${threadId}, 'original', 279),
      (${threadId}, 'continuation', 423), (${threadId}, 'live', 811),
      (${threadId}, 'later', 812), ('other-thread', 'other', 810)`;
    const original = { id: "original", ordinal: 279, status: "completed" };
    const continuation = { id: "continuation", ordinal: 423, status: "completed" };
    const live = { id: "live", ordinal: 811, status: "running" };
    const later = { id: "later", ordinal: 812, status: "queued" };
    const image = { type: "image", id: "page-shot", name: "page.png", mimeType: "image/png", sizeBytes: 123 };
    const input = {
      id: "original-input", runId: original.id, role: "user", createdBy: "user",
      text: "Build the page. Do not publish.",
      attachments: [{ ...image, claimedUploadId: "pending", source: { accessibleText: "Private window" } }],
    };
    const steer = { ...input, id: "original-steer", text: "Use Rune if possible." };
    const other = { ...input, id: "unrelated-user-input", text: "Other user context ".repeat(59_000) };
    const worker = {
      ...input, id: "worker-report", runId: continuation.id, createdBy: "agent",
      text: "Internal context".repeat(100_000),
    };
    const activity = { id: "steer-item", type: "user_message", runId: original.id, messageId: steer.id };
    const bounded = {
      thread: { id: threadId }, runs: [live, later], messages: [], turnItems: [],
    } as unknown as OrchestrationV2ThreadProjection;
    const read: ThreadManagementServiceShape["getThreadRecords"] = (id, _, filter) => {
      expect(id).toBe(threadId);
      expect(filter?.runIds).toEqual(["original", "continuation", "live"]);
      expect(filter?.messageRunIds).toEqual(["original", "continuation", "live"]);
      return Effect.succeed({
        ...bounded, runs: [original, continuation, live], messages: [input, steer, other, worker], turnItems: [activity],
      } as unknown as OrchestrationV2ThreadProjection);
    };
    const recovered = yield* includeProjectBotAssignmentInputs(sql, bounded, RunId.make("live"), read);
    expect(recovered).toMatchObject({ projectBotAssignmentThroughRunId: "live" });
    expect(recovered.runs.map((run) => run.id)).toEqual(["original", "continuation", "live", "later"]);
    expect(recovered.messages.map(({ id, text }) => [id, text])).toEqual([
      ["original-input", "Build the page. Do not publish."],
      ["original-steer", "Use Rune if possible."],
      ["unrelated-user-input", other.text],
      ["worker-report", ""],
    ]);
    expect(recovered.messages[0]?.attachments).toEqual([image]);
    expect(recovered.messages.at(-1)?.attachments).toEqual([]);
    expect(recovered.turnItems).toMatchObject([{ messageId: "original-steer", attachments: [] }]);
    other.text = "Other user context ".repeat(70_000);
    const oversized = yield* includeProjectBotAssignmentInputs(sql, bounded, RunId.make("live"), read);
    expect(oversized).toBe(bounded);
    const queued = yield* includeProjectBotAssignmentInputs(sql, bounded, RunId.make("later"), read);
    expect(queued).toBe(bounded);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))));
});
