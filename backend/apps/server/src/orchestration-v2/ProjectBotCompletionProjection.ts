import { type MessageId, type OrchestrationV2ThreadProjection } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { ThreadManagementServiceShape } from "./ThreadManagementService.ts";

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
    if (message.createdBy !== "agent" ||
        (message.creationSource !== "mcp" && message.creationSource !== "server") ||
        (!recoverCompletions && (message.runId === null || !activeRuns.has(message.runId))))
      return [];
    const source = message.notification?.source;
    return source?.kind === "delegated_task" && source.taskIds.length === 1 &&
      (message.senderThreadId ||
        (message.creationSource === "server" && message.notification?.outcome === "updated" && source.childThreadId))
      ? source.taskIds : [];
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
  if (!parentRunIds.length) return bounded;

  const deliveries = (yield* readRecords(threadId, ["messages"], {
    messageRoles: ["user"],
    delegatedCompletionParentRunIds: parentRunIds,
    messageLimit: 64,
  })).messages;
  const runIds = [...new Set([
    ...parentRunIds,
    ...deliveries.flatMap((message) => message.runId === null ? [] : [message.runId]),
  ])];
  const subagentIds = [...new Set(deliveries.flatMap((message) => message.delegatedCompletion?.taskIds ?? []))];
  const [records, replies] = yield* Effect.all([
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
  return {
    ...bounded,
    runs: merge(bounded.runs, records.runs).sort((a, b) => a.ordinal - b.ordinal),
    subagents: merge(bounded.subagents, [...reportTasks, ...records.subagents]),
    contextTransfers: merge(bounded.contextTransfers, records.contextTransfers),
    messages: merge(bounded.messages, [...anchors, ...inputs, ...recentDeliveries, ...deliveries, ...latestReplies.values()])
      .sort(byTime),
  };
});
