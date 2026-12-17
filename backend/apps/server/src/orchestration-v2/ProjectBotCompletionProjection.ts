import * as Schema from "effect/Schema";
import { type MessageId, type OrchestrationV2ThreadProjection, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { SqlClient } from "effect/sql/SqlClient";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

const encodeAssignment = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const maxAssignmentRuns = 768;
const maxAssignmentInputs = 1024;
const maxAssignmentBytes = 1280 * 1024;
const activeAssignmentRun = (run: OrchestrationV2ThreadProjection["runs"][number]) =>
  ["running", "waiting", "starting", "preparing"].includes(run.status);

/** Completion ownership follows native run and task IDs, independent of transcript pagination. */
export const includeProjectBotCompletions = Effect.fn("includeProjectBotCompletions")(function* (
  recent: OrchestrationV2ThreadProjection,
  bounded: OrchestrationV2ThreadProjection,
  readRecords: ThreadManagementServiceShape["getThreadRecords"],
  pendingMessageIds: readonly MessageId[] = [],
  recoverCompletions = false,
) {
  const threadId = bounded.thread.id;
  if (!threadId.startsWith("tot-project-bot:") &&
      (!threadId.startsWith("tot-persona:") || pendingMessageIds.length === 0)) return bounded;

  const boundedMessages = new Set(bounded.messages.map((message) => message.id));
  const pendingIds = new Set(pendingMessageIds);
  const missingAnchors = pendingMessageIds.filter((id) => !boundedMessages.has(id));
  const anchors = [
    ...bounded.messages.filter((message) => message.role === "user" && pendingIds.has(message.id)),
    ...(missingAnchors.length
      ? (yield* readRecords(threadId, ["messages"], {
          messageIds: missingAnchors,
          messageRoles: ["user"],
        })).messages
      : []),
  ];
  const activeRuns = new Set(recent.runs.filter((run) =>
    ["preparing", "starting", "running", "waiting"].includes(run.status),
  ).map((run) => run.id));
  // Relay recovery can outlive the transcript window. A live handoff also needs its original
  // assignment and ancestor handoffs for tool authorization.
  const activeHandoff = recent.messages.some((message) =>
    message.runId !== null && activeRuns.has(message.runId) && message.delegatedCompletion,
  );
  const recentDeliveries = recoverCompletions || activeHandoff
    ? (yield* readRecords(threadId, ["messages"], {
        messageRoles: ["user"],
        delegatedCompletionOnly: true,
        messageLimit: 32,
      })).messages
    : [];
  const reportTaskIds = [...new Set(recent.messages.flatMap((message) => {
    if (!recoverCompletions && (message.runId === null || !activeRuns.has(message.runId))) return [];
    const report = workerReportSource(message);
    return report ? [report.taskId] : [];
  }).slice(-32))];
  const reportTasks = reportTaskIds.length
    ? (yield* readRecords(threadId, ["subagents"], { subagentIds: reportTaskIds })).subagents
    : [];
  const parentRunIds = [...new Set([
    ...anchors.flatMap((message) => message.runId === null ? [] : [message.runId]),
    ...reportTasks.flatMap((task) => task.runId === null ? [] : [task.runId]),
    ...recentDeliveries.flatMap((message) =>
      message.delegatedCompletion ? [message.delegatedCompletion.parentRunId] : [],
    ),
  ])];
  if (!parentRunIds.length)
    return yield* includeActiveOrigins(recent, bounded, readRecords);

  const deliveries = (yield* readRecords(threadId, ["messages"], {
    messageRoles: ["user"],
    delegatedCompletionParentRunIds: parentRunIds,
    messageLimit: 64,
  })).messages;
  const runIds = [...new Set([
    ...parentRunIds,
    ...deliveries.flatMap((message) => message.runId === null ? [] : [message.runId]),
  ])];
  const scopedRoots = new Set(anchors.flatMap(message =>
    message.runId && message.creationSource === "server" &&
    (message.context?.totVoice === true ||
      (message.createdBy === "agent" && message.senderThreadId?.startsWith("tot-project-bot:")))
      ? [message.runId] : []));
  const scopedRuns = new Set([
    ...scopedRoots,
    ...deliveries.flatMap(message => message.runId && message.delegatedCompletion &&
      scopedRoots.has(message.delegatedCompletion.parentRunId) ? [message.runId] : []),
  ]);
  const subagentIds = [...new Set(deliveries.flatMap((message) => message.delegatedCompletion?.taskIds ?? []))];
  const [records, replies, scopedInputs] = yield* Effect.all([
    readRecords(threadId, ["runs", "subagents", "contextTransfers"], {
      runIds, subagentIds,
      subagentResultTargetRunIds: [...new Set(deliveries.flatMap((message) =>
        message.delegatedCompletion ? [message.delegatedCompletion.parentRunId] : []
      ))],
    }),
    readRecords(threadId, ["messages"], {
      messageRoles: ["assistant"],
      messageRunIds: runIds,
      messageLimit: 100,
    }),
    // A bounded transcript can omit a steer that makes this run unsafe to relay.
    Effect.forEach(scopedRuns, (runId) => readRecords(threadId, ["messages"], {
      messageRoles: ["user"], messageRunIds: [runId], messageLimit: 2,
    }), { concurrency: 2 }),
  ], { concurrency: 2 });
  const knownInputs = new Set([
    ...boundedMessages,
    ...[...anchors, ...recentDeliveries, ...deliveries].map((message) => message.id),
  ]);
  const inputIds = records.runs.flatMap((run) =>
    run.userMessageId === null || knownInputs.has(run.userMessageId) ? [] : [run.userMessageId],
  );
  const inputs = inputIds.length
    ? (yield* readRecords(threadId, ["messages"], { messageIds: inputIds })).messages
    : [];
  const byTime = (a: OrchestrationV2ThreadProjection["messages"][number],
    b: OrchestrationV2ThreadProjection["messages"][number]) =>
    DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt) || a.id.localeCompare(b.id);
  const latestReplies = new Map(replies.messages.filter((message) => !message.streaming)
    .sort(byTime).map((message) => [message.runId, message]));
  const merge = <T extends { readonly id: string }>(base: readonly T[], extra: readonly T[]) =>
    [...new Map([...extra, ...base].map((row) => [row.id, row])).values()];
  return yield* includeActiveOrigins(recent, {
    ...bounded,
    runs: merge(bounded.runs, records.runs).sort((a, b) => a.ordinal - b.ordinal),
    subagents: merge(bounded.subagents, [...reportTasks, ...records.subagents]),
    contextTransfers: merge(bounded.contextTransfers, records.contextTransfers),
    messages: merge(bounded.messages, [...anchors, ...inputs, ...recentDeliveries, ...deliveries,
      ...scopedInputs.flatMap(({ messages }) => messages), ...latestReplies.values()])
      .sort(byTime),
  }, readRecords);
});

function workerReportSource(message: OrchestrationV2ThreadProjection["messages"][number] | undefined) {
  if (message?.createdBy !== "agent" ||
      (message.creationSource !== "mcp" && message.creationSource !== "server")) return;
  const source = message.notification?.source;
  const childThreadId = message.senderThreadId ??
    (message.creationSource === "server" && message.notification?.outcome === "updated" &&
      source?.kind === "delegated_task" ? source.childThreadId : undefined);
  if (childThreadId && source?.kind === "delegated_task" && source.taskIds.length === 1 && source.taskIds[0])
    return { childThreadId, taskId: source.taskIds[0] };
}

const includeActiveOrigins = Effect.fnUntraced(function* (
  recent: OrchestrationV2ThreadProjection,
  projection: OrchestrationV2ThreadProjection,
  readRecords: ThreadManagementServiceShape["getThreadRecords"],
) {
  const threadId = projection.thread.id;
  if (!threadId.startsWith("tot-project-bot:")) return projection;
  const runs = new Map(projection.runs.map((run) => [run.id, run]));
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  const tasks = new Map(projection.subagents.map((task) => [task.id, task]));
  const availableMessages = new Map(recent.messages.map((message) => [message.id, message]));

  for (const active of recent.runs) {
    if (!["preparing", "starting", "running", "waiting"].includes(active.status)) continue;
    let run: typeof active | undefined = active;
    while (run) {
      const messageId: MessageId | null = run.userMessageId;
      const input: OrchestrationV2ThreadProjection["messages"][number] | undefined = messageId === null ? undefined : messages.get(messageId) ?? availableMessages.get(messageId) ??
        (yield* readRecords(threadId, ["messages"], { messageIds: [messageId] })).messages
          .find((message) => message.id === messageId);
      if (input) messages.set(input.id, input);

      let parentId: RunId | null | undefined = input?.delegatedCompletion?.parentRunId ?? run.restartContinuationOfRunId;
      const report: ReturnType<typeof workerReportSource> = parentId == null ? workerReportSource(input) : undefined;
      if (report) {
        const task: OrchestrationV2ThreadProjection["subagents"][number] | undefined = tasks.get(report.taskId) ?? (yield* readRecords(threadId, ["subagents"], {
          subagentIds: [report.taskId],
        })).subagents.find((candidate) => candidate.id === report.taskId);
        if (task?.origin === "app_owned" && task.threadId === threadId &&
            task.childThreadId === report.childThreadId && task.completionDelivery?.state !== "disposed") {
          tasks.set(task.id, task);
          parentId = task.runId;
        }
      }
      if (parentId == null) break;
      const childOrdinal: number = run.ordinal;
      run = runs.get(parentId) ??
        (yield* readRecords(threadId, ["runs"], { runIds: [parentId] })).runs
          .find((candidate) => candidate.id === parentId);
      if (!run || run.ordinal >= childOrdinal) break;
      runs.set(run.id, run);
    }
  }
  if (runs.size === projection.runs.length && messages.size === projection.messages.length &&
      tasks.size === projection.subagents.length) return projection;
  return {
    ...projection,
    runs: [...runs.values()].sort((a, b) => a.ordinal - b.ordinal),
    messages: [...messages.values()].sort((a, b) =>
      DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt) || a.id.localeCompare(b.id)),
    subagents: [...tasks.values()],
  };
});

/** Assignment verification reads canonical inputs separately from the pinned UI window. */
export const includeProjectBotAssignmentInputs = Effect.fn("includeProjectBotAssignmentInputs")(function* (
  sql: SqlClient,
  projection: OrchestrationV2ThreadProjection,
  throughRunId: RunId,
  readRecords: ThreadManagementServiceShape["getThreadRecords"],
) {
  const { id: threadId } = projection.thread;
  if (!threadId.startsWith("tot-project-bot:") ||
      !projection.runs.some((run) => run.id === throughRunId && activeAssignmentRun(run)))
    return projection;

  const rows = yield* sql<{ run_id: string }>`
    SELECT candidate.run_id
    FROM orchestration_v2_projection_runs AS anchor
    JOIN orchestration_v2_projection_runs AS candidate ON candidate.thread_id = anchor.thread_id
      AND candidate.ordinal BETWEEN anchor.ordinal - ${maxAssignmentRuns - 1} AND anchor.ordinal
    WHERE anchor.thread_id = ${threadId} AND anchor.run_id = ${throughRunId}
    ORDER BY candidate.ordinal ASC
  `;
  if (!rows.length) return projection;
  const runIds = rows.map(({ run_id }) => RunId.make(run_id));
  const inputs = yield* readRecords(threadId, ["runs", "messages", "turnItems"], {
    runIds, messageRunIds: runIds, turnItemRunIds: runIds,
    messageRoles: ["user"], turnItemTypes: ["user_message"], messageLimit: maxAssignmentInputs + 1,
  });
  const messages = inputs.messages.map(({ context, ...message }) => ({
    ...message,
    text: message.createdBy === "user" ? message.text : "",
    // Keep bounded file references for verified handoffs, without snapshot
    // metadata, upload claims, or duplicate copies on turn items.
    attachments: message.createdBy === "user" && !context?.totProjectHandoff
      ? (message.attachments ?? []).map(({ type, id, name, mimeType, sizeBytes }) =>
          ({ type, id, name, mimeType, sizeBytes }))
      : [],
    ...(context?.totProjectHandoff
      ? { context: { version: 1 as const, records: [], totProjectHandoff: {} } }
      : {}),
  }));
  const turnItems = inputs.turnItems.flatMap((item) => item.type === "user_message"
    ? [{ ...item, text: "", attachments: [], context: undefined }]
    : []);
  const throughRun = inputs.runs.find((run) => run.id === throughRunId);
  if (!throughRun || !activeAssignmentRun(throughRun) || inputs.runs.length !== rows.length ||
      messages.length > maxAssignmentInputs || turnItems.length > maxAssignmentInputs ||
      Buffer.byteLength(encodeAssignment([messages, turnItems])) > maxAssignmentBytes)
    return projection;
  const merge = <T extends { readonly id: string }>(recent: readonly T[], canonical: readonly T[]) =>
    [...new Map([...recent, ...canonical].map((row) => [row.id, row])).values()];
  const window = new Set(runIds);
  return {
    ...projection,
    // Do not certify older input rows retained for unrelated control/completion work.
    runs: merge(projection.runs.filter((run) => run.ordinal > throughRun.ordinal), inputs.runs)
      .sort((a, b) => a.ordinal - b.ordinal),
    messages: merge(projection.messages.filter((message) =>
      message.role !== "user" || message.runId === null || !window.has(message.runId)), messages),
    turnItems: merge(projection.turnItems.filter((item) =>
      item.type !== "user_message" || item.runId === null || !window.has(item.runId)), turnItems),
    projectBotAssignmentThroughRunId: throughRunId,
  };
});
