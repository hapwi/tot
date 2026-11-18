import { terminalRunStatuses } from "../shared/live-thread.ts";
import type { LiveRun, LiveReply, LiveActivity, ThreadFrame } from "../shared/live-thread.ts";
import type { ChatThreadEvent, ChatRun, PublicChatMessage, ChatTurnItem } from "./contracts.ts";
import { coordinatorEvent, coordinatorTurnItem } from "./contracts.ts";
type LiveSession = { threadId?: string; environmentId?: string };
type WorkFor = (messageId: string | null | undefined) => string | null | undefined;
type RunUpdate = Pick<ChatRun, "id" | "threadId" | "status"> & Partial<ChatRun>;
import { factEnvelope } from "../personal-memory.ts";
import { publicChatActivity } from "./activity.ts";
import { harnessLatency } from "./harness-performance.ts";

// The in-flight turn of Tot's own thread, passed from its backend stream straight to the browser,
// the way T3's client receives thread events. No database write or state projection sits in this
// path; the durable transcript still arrives separately. Reasoning text and tool payloads stay out,
// as in the durable feed.
export class LiveThread {
  listeners = new Set<(frame: ThreadFrame) => void>();
  threadId: string | null = null;
  runs = new Map<string, LiveRun>();
  replies = new Map<string, LiveReply>();
  activity = new Map<string, LiveActivity>();
  private firstEvents = new Set<string>();
  private firstTools = new Set<string>();
  private providerStarts = new Map<string, string>();

  constructor() {
    this.reset(null);
  }
  reset(threadId: string | null) {
    Object.assign(this, { threadId, runs: new Map(), replies: new Map(), activity: new Map() });
    this.firstEvents.clear();
    this.firstTools.clear();
    this.providerStarts.clear();
  }
  subscribe(listener: (frame: ThreadFrame) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(frame: ThreadFrame) {
    for (const listener of this.listeners) listener(frame);
  }
  snapshot(): Extract<ThreadFrame, { type: "snapshot" }> {
    return {
      type: "snapshot",
      threadId: this.threadId,
      runs: [...this.runs.values()],
      replies: [...this.replies.values()],
      activity: [...this.activity.values()],
    };
  }
  /** Applies one backend stream item. `workFor(messageId)` names the Tot request a run answers. */
  apply(item: ChatThreadEvent, session: LiveSession, workFor: WorkFor) {
    if (session.threadId !== this.threadId && item.kind !== "snapshot") {
      this.reset(session.threadId ?? null);
      this.emit(this.snapshot());
    }
    if (item.kind === "snapshot") {
      if (item.projection?.thread?.id !== session.threadId) return;
      this.reset(session.threadId ?? null);
      for (const run of item.projection.runs ?? [])
        if (!terminalRunStatuses.has(run.status)) this.run(run, workFor, false);
      for (const message of item.projection.messages ?? [])
        this.message(message, session, workFor, false);
      for (const turnItem of item.projection.turnItems ?? [])
        this.turnItem(turnItem, session, workFor, false);
      this.emit(this.snapshot());
      return;
    }
    const event = item.kind === "event" ? coordinatorEvent(item.event) : null;
    if (event?.type === "run.created" || event?.type === "run.updated")
      this.run(event.payload, workFor);
    else if (event?.type === "message.updated") this.message(event.payload, session, workFor);
    else if (event?.type === "turn-item.updated") this.turnItem(event.payload, session, workFor);
  }
  run(run: RunUpdate, workFor: WorkFor, emit = true) {
    if (run?.threadId !== this.threadId || typeof run.id !== "string") return;
    const known = this.runs.get(run.id),
      next: LiveRun = {
        id: run.id,
        userMessageId: run.userMessageId ?? null,
        workId: workFor(run.userMessageId) ?? null,
        status: run.status,
        startedAt:
          run.workStartedAt ?? run.startedAt ?? run.requestedAt ?? known?.startedAt ?? null,
        ...(known?.activityWorkId ? { activityWorkId: known.activityWorkId } : {}),
      };
    const providerStart = run.startedAt ?? run.requestedAt;
    if (providerStart) this.providerStarts.set(run.id, providerStart);
    if (terminalRunStatuses.has(run.status)) {
      this.runs.delete(run.id);
      for (const [id, reply] of this.replies) if (reply.runId === run.id) this.replies.delete(id);
      for (const [id, entry] of this.activity) if (entry.runId === run.id) this.activity.delete(id);
      this.firstEvents.delete(run.id);
      this.firstTools.delete(run.id);
      this.providerStarts.delete(run.id);
    } else this.runs.set(run.id, next);
    if (emit) this.emit({ type: "run", run: next });
  }
  message(message: PublicChatMessage, session: LiveSession, workFor: WorkFor, emit = true) {
    if (
      message?.threadId !== this.threadId ||
      typeof message.text !== "string" ||
      !message.runId ||
      !this.runs.has(message.runId)
    )
      return;
    if (message.role === "user") {
      // A steering message joins the active run. Its run acknowledgement retires the composer's send state,
      // and later activity belongs to it, as Tot records it durably.
      const workId = workFor(message.id),
        run = this.runs.get(message.runId);
      if (!workId) return;
      if (!run) return;
      run.activityWorkId = workId;
      if (emit) this.emit({ type: "user", id: message.id, runId: message.runId });
      return;
    }
    if (message.role !== "assistant" || message.text.length > 500000) return;
    if (message.text.trim()) this.providerEvent(message.runId, message.createdAt, false, emit);
    const id = `tot-chat-message:${session.environmentId}:${message.id}`,
      previous = this.replies.get(id);
    const reply = {
      id,
      runId: message.runId,
      workId: this.runs.get(message.runId)!.workId,
      text: factEnvelope(message.text).text,
      streaming: message.streaming !== false,
      createdAt: previous?.createdAt ?? message.createdAt,
    };
    this.replies.set(id, reply);
    if (!emit) return;
    // Streaming text grows at the end; send only the new part when it does.
    if (previous && reply.text.startsWith(previous.text) && reply.streaming === previous.streaming)
      this.emit({
        type: "append",
        id,
        base: previous.text.length,
        text: reply.text.slice(previous.text.length),
      });
    else this.emit({ type: "reply", reply });
  }
  turnItem(value: ChatTurnItem, session: LiveSession, workFor: WorkFor, emit = true) {
    const item = coordinatorTurnItem(value);
    if (!item || !item.runId || item.threadId !== this.threadId || !this.runs.has(item.runId))
      return;
    if (!["user_message", "checkpoint"].includes(item.type))
      this.providerEvent(
        item.runId,
        item.startedAt ?? item.updatedAt,
        [
          "dynamic_tool",
          "mcp_tool_call",
          "command_execution",
          "web_search",
          "file_search",
        ].includes(item.type),
        emit,
      );
    if (item.type === "assistant_message") {
      this.message(
        {
          id: item.messageId,
          threadId: item.threadId,
          runId: item.runId,
          role: "assistant",
          text: item.text,
          streaming: item.streaming,
          createdAt: item.startedAt ?? item.updatedAt,
        },
        session,
        workFor,
        emit,
      );
      return;
    }
    const previous = this.activity.get(item.id),
      entry = publicChatActivity(item, previous, new Date().toISOString());
    if (!entry) return;
    const run = this.runs.get(item.runId),
      next = { ...entry, runId: item.runId, workId: run!.activityWorkId ?? run!.workId };
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    this.activity.set(item.id, next);
    if (emit) this.emit({ type: "activity", activity: next });
  }
  private providerEvent(runId: string, at: string, tool = false, emit = true) {
    const started = this.providerStarts.get(runId);
    if (!started) return;
    const elapsed = Date.parse(at) - Date.parse(started);
    if (!this.firstEvents.has(runId)) {
      this.firstEvents.add(runId);
      if (emit) harnessLatency("first_provider_event", elapsed);
    }
    if (tool && !this.firstTools.has(runId)) {
      this.firstTools.add(runId);
      if (emit) harnessLatency("first_tool", elapsed);
    }
  }
}
