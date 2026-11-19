// Use the desktop thread reducer and its visible turn items on iPhone, including replay and rollback.
import {
  applyOrchestrationV2ProjectionEvent,
  type Projection,
} from "../../../web/src/lib/chat/projection";
import { internalBackgroundItem } from "../../../web/src/lib/chat/background-visibility";
import { stripReplyLink } from "../../../web/src/lib/chat/reply-context";
import { isRecord } from "../../../src/shared/json";
import type { ChatThreadEvent } from "../../../src/chat/contracts";

const ACTIVE_CHILD = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
let projection: Projection | null = null;
let sequence = -1;
let partialTimeline = false;
let latestLocalTurnOrdinal: number | null = null;

export function receive(raw: string, thread: string, environment: string): string | null {
  const frame = JSON.parse(raw) as ChatThreadEvent;
  if (frame.kind === "snapshot") {
    if (frame.projection.thread.id !== thread) return null;
    const next = frame.projection as Projection;
    projection = frame.turnItemsOmitLocalVisible
      ? {
          ...next,
          turnItems: [
            ...next.visibleTurnItems
              .filter((row) => row.visibility === "local" || row.sourceThreadId === thread)
              .map((row) => row.item),
            ...next.turnItems,
          ],
        }
      : next;
    sequence = frame.snapshotSequence;
    partialTimeline = Boolean(frame.hasMoreHistory || frame.historyCursor);
    latestLocalTurnOrdinal = frame.latestLocalTurnOrdinal ?? null;
  } else if (frame.kind === "event" && projection && frame.sequence > sequence) {
    if (typeof frame.event.threadId === "string" && frame.event.threadId !== thread) return null;
    sequence = frame.sequence;
    if (frame.event.type === "thread.deleted") {
      projection = null;
      return JSON.stringify({ messages: [], observed: [], runs: [], children: [] });
    }
    const previous = projection;
    projection = applyOrchestrationV2ProjectionEvent(
      projection,
      frame.event as Parameters<typeof applyOrchestrationV2ProjectionEvent>[1],
      { partialTimeline, latestLocalTurnOrdinal },
    );
    if (!projection) return null;
    if (
      frame.event.type === "turn-item.updated" &&
      isRecord(frame.event.payload) &&
      typeof frame.event.payload.ordinal === "number"
    ) {
      latestLocalTurnOrdinal = Math.max(latestLocalTurnOrdinal ?? 0, frame.event.payload.ordinal);
    }
    if (
      previous.runs === projection.runs &&
      previous.messages === projection.messages &&
      previous.providerTurns === projection.providerTurns &&
      previous.providerSessions === projection.providerSessions &&
      previous.providerThreads === projection.providerThreads &&
      previous.turnItems === projection.turnItems &&
      previous.visibleTurnItems === projection.visibleTurnItems &&
      previous.subagents === projection.subagents
    )
      return null;
  } else return null;

  const sources = new Map(projection.messages.map((m) => [m.id, m]));
  const runs = new Map(projection.runs.map((r) => [r.id, r]));
  const messages = projection.visibleTurnItems.flatMap(({ item }) => {
    if (item.type !== "assistant_message" && item.type !== "user_message") return [];
    if (internalBackgroundItem(item)) return [];
    const user = item.type === "user_message";
    const source = sources.get(item.messageId);
    return [
      {
        id: user ? item.messageId : `tot-chat-message:${environment}:${item.messageId}`,
        role: user ? "user" : "assistant",
        text: stripReplyLink(item.text),
        work_id: user ? item.messageId : item.runId ? runs.get(item.runId)?.userMessageId : null,
        run_id: item.runId,
        created_at: source?.createdAt ?? item.startedAt ?? item.updatedAt,
        streaming: item.type === "assistant_message" && item.streaming,
      },
    ];
  });
  const active = projection.runs.findLast((run) => run.status === "running");
  const providerThread = projection.providerThreads.find((t) => t.id === active?.providerThreadId);
  const session = projection.providerSessions.find(
    (s) => s.id === providerThread?.providerSessionId,
  );
  const canSteer =
    active &&
    session?.capabilities.turns.supportsActiveSteering &&
    projection.providerTurns.some(
      (t) =>
        t.runAttemptId === active.activeAttemptId &&
        t.nodeId === active.rootNodeId &&
        t.status === "running",
    ) &&
    !projection.turnItems.some(
      (t) => t.runId === active.id && t.type === "compaction" && t.status === "running",
    ) &&
    !/^\/(?:compact|logout)$/i.test(sources.get(active.userMessageId)?.text.trim() ?? "");
  // Keep terminal and parked runs for acknowledging a phone send that finished before reconnect.
  return JSON.stringify({
    messages,
    steerableRunId: canSteer ? active.id : null,
    observed: projection.messages
      .filter((m) => m.role === "user" && m.createdBy === "user")
      .map((m) => m.id),
    runs: projection.runs.map((r) => ({
      id: r.id,
      status: r.status,
      userMessageId: r.userMessageId,
    })),
    // Delegated children keep executing after the parent turn ends (desktop `backgroundActivity`).
    children: (projection.subagents ?? [])
      .filter((child) => ACTIVE_CHILD.has(child.status))
      .map((child) => ({
        id: child.id,
        title: child.title?.trim() || "Background task",
        status: child.status,
        childThreadId: child.childThreadId ?? null,
      })),
  });
}
