// Use the desktop thread reducer and its visible turn items on iPhone, including replay and rollback.
import {
  applyOrchestrationV2ProjectionEvent,
  type Projection,
} from "./lib/chat/projection";
import { internalBackgroundItem } from "./lib/chat/background-visibility";
import { mergeOlderHistoryIntoProjection } from "./lib/chat/history";
import { stripReplyLink } from "./lib/chat/reply-context";
import { isRecord } from "../../../src/shared/json";
import type { ChatThreadEvent } from "./model/chat-contracts";
import { visualContent, visualKind } from "./conversation-visuals";
import { personaSetupMessages, type SetupPersona } from "./lib/persona-setup";
import { asyncAnswerRequestId, questionAnswerPairs } from "./model/question-answer";

type VisibleItem = Projection["visibleTurnItems"][number]["item"];
type VisibleRow = Projection["visibleTurnItems"][number];
const sameRow = (a: VisibleRow, b: VisibleRow) =>
  a.sourceThreadId === b.sourceThreadId && a.sourceItemId === b.sourceItemId;
const visualDetails = new Map<string, ReturnType<typeof visualContent>>();
const visualId = (thread: string, item: string) => `visual:${thread}:${item}`;

const RELAY_PREFIX = '[T3 Code: the agent in T3 thread "';
const RELAY_SUFFIX = '" sent this message, not the user.]';
function stripRelayPrefix(text: string): string {
  if (!text.startsWith(RELAY_PREFIX)) return text;
  const rest = text.slice(RELAY_PREFIX.length);
  const end = rest.indexOf(RELAY_SUFFIX);
  if (end <= 0) return text;
  const id = rest.slice(0, end);
  if (id.includes('"') || id.includes("\n")) return text;
  return rest.slice(end + RELAY_SUFFIX.length).trimStart();
}

const ACTIVE_CHILD = new Set(["pending", "queued", "preparing", "starting", "running", "waiting"]);
let projection: Projection | null = null;
let sequence = -1;
let partialTimeline = false;
let historyCursor: string | null = null;
let latestLocalTurnOrdinal: number | null = null;
let personas: readonly SetupPersona[] = [];

export function receivePersonas(raw: string, environment: string) {
  personas = JSON.parse(raw) as SetupPersona[];
  return window(environment);
}

// Blood sends whole items. Between two replacements it may also send the
// matching message, which only updates projection.messages. Keep that frame
// in order and never look past a duplicate, reset or visibility change.
function supersededStreamItem(frames: ChatThreadEvent[], index: number, thread: string): boolean {
  const frame = frames[index]!;
  if (frame.kind !== "event" || frame.event.type !== "turn-item.updated" || frame.event.threadId !== thread)
    return false;
  const item = frame.event.payload;
  if (
    !isRecord(item) || item.type !== "assistant_message" || item.streaming !== true ||
    item.threadId !== thread || typeof item.id !== "string" || typeof item.ordinal !== "number"
  ) return false;

  let next = frames[index + 1];
  if (next?.kind !== "event" || next.sequence <= frame.sequence) return false;
  if (next.event.type === "message.updated") {
    const message = next.event.payload;
    if (
      next.event.threadId !== thread || !isRecord(message) || message.role !== "assistant" ||
      message.streaming !== true || message.id !== item.messageId ||
      message.runId !== item.runId || message.nodeId !== item.nodeId
    ) return false;
    const following = frames[index + 2];
    if (following?.kind !== "event" || following.sequence <= next.sequence) return false;
    next = following;
  }
  const replacement = next.event.payload;
  return next.event.type === "turn-item.updated" && next.event.threadId === thread &&
    isRecord(replacement) && replacement.threadId === thread && replacement.type === item.type &&
    replacement.streaming === true && replacement.status === item.status &&
    replacement.id === item.id && replacement.ordinal === item.ordinal &&
    replacement.messageId === item.messageId && replacement.runId === item.runId &&
    replacement.nodeId === item.nodeId;
}

/** Serialize the visible window once after replay. */
export function receiveBatch(raw: string, thread: string, environment: string): string | null {
  let changed = false;
  const frames = JSON.parse(raw) as ChatThreadEvent[];
  if (frames.length <= 3) {
    // A compacted reply is a message, a turn item and a sync marker.
    for (const frame of frames) changed = applyFrame(frame, thread) || changed;
  } else {
    for (let index = 0; index < frames.length; index++) {
      const frame = frames[index]!;
      if (index + 1 < frames.length && supersededStreamItem(frames, index, thread)) continue;
      changed = applyFrame(frame, thread) || changed;
    }
  }
  if (!changed) return null;
  return window(environment) ?? JSON.stringify({ messages: [], observed: [], runs: [], children: [] });
}

function applyFrame(frame: ChatThreadEvent, thread: string): boolean {
  if (frame.kind === "snapshot") {
    if (frame.projection.thread.id !== thread) return false;
    const next = frame.projection as Projection;
    const restored = frame.turnItemsOmitLocalVisible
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
    const first = restored.visibleTurnItems[0];
    // Keep a contiguous loaded prefix. A disjoint window must page from its new boundary
    // so the intervening rows are not skipped. An older sequence is an authoritative reset.
    const overlap = first && frame.historyCursor && frame.snapshotSequence >= sequence
      ? projection?.visibleTurnItems.findIndex((row) => sameRow(row, first)) ?? -1
      : -1;
    if (projection && overlap > 0) {
      projection = mergeOlderHistoryIntoProjection(restored, projection.visibleTurnItems.slice(0, overlap));
    } else {
      projection = restored;
      historyCursor = frame.historyCursor ?? null;
      partialTimeline = Boolean(frame.hasMoreHistory || historyCursor);
    }
    sequence = frame.snapshotSequence;
    latestLocalTurnOrdinal = frame.latestLocalTurnOrdinal ?? null;
  } else if (frame.kind === "event" && projection && frame.sequence > sequence) {
    if (typeof frame.event.threadId === "string" && frame.event.threadId !== thread) return false;
    sequence = frame.sequence;
    if (frame.event.type === "thread.deleted") {
      projection = null;
      visualDetails.clear();
      historyCursor = null;
      return true;
    }
    const previous = projection;
    projection = applyOrchestrationV2ProjectionEvent(
      projection,
      frame.event as Parameters<typeof applyOrchestrationV2ProjectionEvent>[1],
      { partialTimeline, latestLocalTurnOrdinal },
    );
    if (!projection) return true;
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
      return false;
  } else return false;

  return true;
}

/** Page the same visible turn items as desktop while live events continue on this reducer. */
export function receiveHistory(raw: string, cursor: string, environment: string) {
  if (!projection || historyCursor !== cursor) return null;
  const page = JSON.parse(raw) as {
    items?: Projection["visibleTurnItems"];
    nextCursor?: string | null;
    hasMoreHistory?: boolean;
  };
  if (!Array.isArray(page.items) || (page.hasMoreHistory && (!page.nextCursor || page.nextCursor === cursor)))
    return null;
  projection = mergeOlderHistoryIntoProjection(projection, page.items);
  historyCursor = page.hasMoreHistory ? page.nextCursor ?? null : null;
  partialTimeline = historyCursor !== null;
  return window(environment);
}

// The compact thread feed omits large tool results. Apply the on-demand read only to a matching,
// still-visible card; never replace a turn item in the live reducer with an older network response.
export function receiveVisual(raw: string, thread: string, itemId: string, environment: string) {
  const visible = projection?.visibleTurnItems.find((row) =>
    row.sourceThreadId === thread && String(row.item.id) === itemId);
  if (!visible) return null;
  const kind = visualKind(visible.item);
  if (!kind || kind === "image") return null;
  const item = (JSON.parse(raw) as { item?: VisibleItem }).item;
  const content = item && String(item.id) === itemId && item.threadId === thread && visualKind(item) === kind
    ? visualContent(kind, item)
    : null;
  visualDetails.set(visualId(thread, itemId), content);
  return window(environment);
}

function window(environment: string): string | null {
  if (!projection) return null;
  const sources = new Map(projection.messages.map((m) => [m.id, m]));
  const answers = new Map(projection.turnItems.flatMap((item) =>
    item.type === "user_input_request" && item.questionAnswer
      ? [[item.questionAnswer.requestId, item] as const] : []));
  const runs = new Map(projection.runs.map((r) => [r.id, r]));
  const setup = personaSetupMessages(projection.visibleTurnItems.map(({ item }) =>
    item.type === "user_message" && !item.startedAt
      ? { ...item, startedAt: sources.get(item.messageId)?.createdAt }
      : item), personas);
  const inWindow = new Set<string>();
  const messages = projection.visibleTurnItems.flatMap<Record<string, unknown>>(({ item, sourceThreadId }) => {
    if (internalBackgroundItem(item)) return [];
    const kind = visualKind(item);
    if (kind) {
      const id = visualId(sourceThreadId, String(item.id));
      inWindow.add(id);
      const content = visualDetails.has(id) ? visualDetails.get(id) : visualContent(kind, item);
      const lookup = !content && !visualDetails.has(id) && item.type === "dynamic_tool" && item.outputOmitted
        ? { threadId: sourceThreadId, itemId: String(item.id) }
        : undefined;
      return [{
        id, role: "visual", text: "", work_id: null, run_id: item.runId,
        created_at: item.startedAt ?? item.updatedAt, visual: { kind, lookup, ...content },
      }];
    }
    if (item.type !== "assistant_message" && item.type !== "user_message") return [];
    const user = item.type === "user_message";
    const source = sources.get(item.messageId);
    const createdBy = source?.createdBy ?? (user ? item.createdBy : undefined);
    if (user && createdBy === "system") return [];
    const senderThreadId =
      user && typeof source?.senderThreadId === "string" && source.senderThreadId.trim()
        ? source.senderThreadId.trim()
        : undefined;
    const isAgent = user && (createdBy === "agent" || senderThreadId !== undefined);
    const answerId = user && !isAgent && item.createdBy === "user" && item.creationSource === "server"
      ? asyncAnswerRequestId(item.messageId) : undefined;
    const answered = answerId ? answers.get(answerId) : undefined;
    const flow = setup.get(item.id);
    const photos = (source?.attachments?.length ? source.attachments : item.attachments ?? [])
      .filter((attachment) => attachment.type === "image")
      .map(({ id, type, name, mimeType, sizeBytes }) => ({
        id, type, name, mimeType, sizeBytes, url: "", threadAttachment: true,
      }));
    const rawText = stripReplyLink(item.text);
    return [
      {
        id: user ? item.messageId : `tot-chat-message:${environment}:${item.messageId}`,
        role: user ? (isAgent ? "agent" : "user") : "assistant",
        text: isAgent ? stripRelayPrefix(rawText) : rawText,
        work_id: user ? item.messageId : item.runId ? runs.get(item.runId)?.userMessageId : null,
        run_id: item.runId,
        created_at: (user ? source?.createdAt ?? item.startedAt : item.startedAt ?? source?.createdAt)
          ?? item.updatedAt,
        photos,
        questionAnswers: answered?.threadId === sourceThreadId
          ? questionAnswerPairs(item.text, answered.questions, answered.questionAnswer?.answers)
          : undefined,
        streaming: item.type === "assistant_message" && item.streaming,
        ...(isAgent ? { createdBy: "agent" } : {}),
        ...(senderThreadId ? { senderThreadId } : {}),
        personaSetup: flow?.contentId === item.id
          ? { phase: flow.phase, id: flow.id, name: flow.name, requestId: flow.requestId, updating: flow.updating }
          : undefined,
      },
    ];
  });
  for (const id of visualDetails.keys()) if (!inWindow.has(id)) visualDetails.delete(id);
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
    historyCursor,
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
