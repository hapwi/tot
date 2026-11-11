import type { Photo } from "../api.ts";
import type { ChatCommand, ChatProjection } from "../../../../src/chat/contracts.ts";
import { ChatAcceptanceUnknown, ChatRpc } from "./rpc.ts";
import { canSendChatMessage, ChatThreadStore, type ChatThreadState } from "./thread.ts";
import { PersonaOutbox, type PersonaSend } from "./persona-outbox.ts";

export type MessageCommand = Extract<ChatCommand, { type: "message.dispatch" }>;
export type PendingMessage = {
  command: MessageCommand;
  phase: "uploading" | "sending" | "unconfirmed" | "accepted";
  submittedAt?: string;
  localAttachments?: readonly Photo[];
  draft?: { text: string; photoIds: string[]; taskId?: string; context?: string };
};
export type ChatSessionState = ChatThreadState & {
  pending: PendingMessage | null;
  optimistic: PendingMessage[];
  accepted: MessageCommand | null;
  acceptedDraft?: PendingMessage["draft"];
  personaSends: PersonaSend[];
};
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;

/** Local uploads and sends do not establish work. After acceptance, wait for the reported run. */
export function chatWorking(state: ChatSessionState) {
  // A dispatched message counts as work at once, so the working line does not wait for the
  // acceptance round trip. Uploads show their own progress; an unconfirmed send waits to reconcile.
  if (state.pending?.phase === "sending" || state.pending?.phase === "accepted") return true;
  if (!state.accepted) return false;
  const message = state.projection?.messages.find((item) => item.id === state.accepted!.messageId);
  const run = state.projection?.runs.findLast(
    (item) => item.id === message?.runId || item.userMessageId === state.accepted!.messageId,
  );
  if (run) return ["queued", "preparing", "starting", "running", "waiting"].includes(run.status);
  return Boolean(message || state.optimistic.some((item) => item.command.messageId === state.accepted!.messageId));
}

export function activeChatRun(projection: Pick<NonNullable<ChatThreadState["projection"]>, "runs"> | null) {
  return (
    projection?.runs.findLast((run) =>
      ["preparing", "starting", "running", "waiting"].includes(run.status),
    ) ?? null
  );
}

export function chatMessageCommand(input: {
  thread: ChatProjection["thread"];
  text: string;
  attachments: MessageCommand["attachments"];
  projection?: ChatProjection | null;
}): MessageCommand {
  const active = activeChatRun(input.projection ?? null);
  const activeMessage = input.projection?.messages.find((message) => message.id === active?.userMessageId);
  // Match T3's composer guard (MIT; backend/LICENSE). Queue during
  // compaction so acceptance does not depend on provider steering support.
  const compactCommand = (message: { text: string; attachments: readonly unknown[] }) =>
    message.attachments.length === 0 && message.text.trim().toLowerCase() === "/compact";
  const queue = active && (
    active.status !== "running" || compactCommand(input) ||
    (activeMessage && compactCommand(activeMessage)) ||
    input.projection?.turnItems.some((item) =>
      item.runId === active.id && item.type === "compaction" && item.status === "running")
  );
  return {
    type: "message.dispatch",
    commandId: crypto.randomUUID(),
    messageId: crypto.randomUUID(),
    threadId: input.thread.id,
    text: input.text,
    attachments: input.attachments,
    createdBy: "user",
    creationSource: "web",
    modelSelection: input.thread.modelSelection,
    // T3's native auto intent resolves the current run even while the client history lags.
    ...(!queue && !compactCommand(input) ? { deliveryIntent: "auto" as const } : {}),
    dispatchMode: queue
      ? { type: "queue_after_active" }
      : active
        ? { type: "steer_active", targetRunId: active.id }
        : { type: "start_immediately" },
  };
}

/** A durable browser receipt; reconnect only observes acceptance and never resubmits a command. */
export class ChatSession {
  readonly personas: PersonaOutbox;
  private releasePersonas: () => void;
  private restoredUpload = false;
  draftImportWarning?: string;
  readonly environmentId: string;
  readonly thread: ChatThreadStore;
  private storage: Storage;
  private key: string;
  private listeners = new Set<() => void>();
  private state: ChatSessionState;
  private release: () => void;
  private closed = false;
  private waitingToSend = false;
  private observationTimer: ReturnType<typeof setTimeout> | undefined;
  private observingDelivery = false;
  private observationDelay = 0;

  constructor(environmentId: string, threadId: string, rpc: ChatRpc, storage: Storage) {
    this.environmentId = environmentId;
    this.thread = new ChatThreadStore(threadId, rpc);
    this.storage = storage;
    this.key = `tot:chat-pending:${environmentId}:${threadId}`;
    this.personas = new PersonaOutbox(storage, `tot:persona-pending:${environmentId}:${threadId}`, threadId);
    let pending: PendingMessage | null = null;
    try {
      const saved = JSON.parse(storage.getItem(this.key) ?? "null");
      if (
        saved?.command?.type === "message.dispatch" &&
        saved.command.threadId === threadId &&
        typeof saved.command.commandId === "string" &&
        typeof saved.command.messageId === "string" &&
        typeof saved.command.text === "string" &&
        Array.isArray(saved.command.attachments)
      )
        pending = {
          command: saved.command,
          draft: saved.draft,
          submittedAt: typeof saved.submittedAt === "string" ? saved.submittedAt : undefined,
          phase: saved.phase === "uploading" ? "uploading" : saved.phase === "accepted" ? "accepted" : "unconfirmed",
        };
    } catch {
      /* Invalid local receipts never create a command. */
    }
    this.restoredUpload = pending?.phase === "uploading";
    this.state = {
      ...this.thread.getState(),
      pending,
      optimistic: [...(pending ? [pending] : []), ...this.personas.getState()],
      accepted: null,
      personaSends: this.personas.getState(),
    };
    this.releasePersonas = this.personas.subscribe(() => {
      const visible = new Set(this.state.projection?.messages.map(message => message.id));
      const oldIds = new Set(this.state.personaSends.map(item => item.command.messageId));
      this.set({ ...this.state, personaSends: this.personas.getState(), optimistic: [
        ...this.state.optimistic.filter(item => !oldIds.has(item.command.messageId)),
        ...this.personas.getState().filter(item => !visible.has(item.command.messageId)),
      ] });
      this.personas.observe(visible);
    });
    this.release = this.thread.subscribe(() => {
      const projection = this.thread.getState().projection;
      const command = this.state.pending?.command;
      const found =
        command &&
        (projection?.messages.some((message) => message.id === command.messageId) ||
          projection?.visibleTurnItems.some(
            (row) => row.item.type === "user_message" && row.item.messageId === command.messageId,
          ));
      if (found) this.storage.removeItem(this.key);
      const visible = new Set(
        projection?.visibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message" ? [item.messageId] : [],
        ),
      );
      const previousOptimistic = this.state.optimistic;
      const optimistic = previousOptimistic
        .filter((item) => !visible.has(item.command.messageId))
        .map((item) =>
          item.phase !== "accepted" && projection?.messages.some((message) => message.id === item.command.messageId)
            ? { ...item, phase: "accepted" as const }
            : item,
        );
      this.set({
        ...this.thread.getState(),
        optimistic: optimistic.length === previousOptimistic.length &&
          optimistic.every((item, index) => item === previousOptimistic[index])
          ? previousOptimistic : optimistic,
        pending: found ? null : this.state.pending,
        accepted: found ? command : this.state.accepted,
        acceptedDraft: found ? this.state.pending?.draft : this.state.acceptedDraft,
        personaSends: this.personas.getState(),
      });
      this.personas.observe(new Set(projection?.messages.map(message => message.id)));
    });
  }

  getState = () => this.state;
  recoverPreparing() {
    if (!this.restoredUpload || this.state.pending?.phase !== "uploading") return null;
    const pending = this.state.pending;
    this.storage.removeItem(this.key);
    this.restoredUpload = false;
    this.set({ ...this.state, pending: null, optimistic: [] });
    return pending;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(state: ChatSessionState) {
    if (state.pending?.command.commandId !== this.state.pending?.command.commandId ||
      !state.connected || state.pending?.phase !== "unconfirmed" || this.closed) {
      clearTimeout(this.observationTimer);
      this.observationTimer = undefined;
      this.observationDelay = 0;
    }
    this.state = state;
    for (const listener of this.listeners) listener();
    this.observeDelivery();
  }

  private observeDelivery() {
    if (this.closed || !this.state.connected || this.state.pending?.phase !== "unconfirmed" ||
      this.observingDelivery || this.observationTimer !== undefined) return;
    // Acceptance can arrive while the thread subscription is replaying. Read the
    // saved identity independently; neither a failed read nor absence resends it.
    this.observationTimer = setTimeout(() => {
      this.observationTimer = undefined;
      this.observingDelivery = true;
      void this.reconcile().catch(() => false).finally(() => {
        this.observingDelivery = false;
        this.observationDelay = Math.min(15000, Math.max(1000, this.observationDelay * 2));
        this.observeDelivery();
      });
    }, this.observationDelay);
  }
  private show(pending: PendingMessage) {
    this.set({
      ...this.state,
      pending,
      optimistic: [
        ...this.state.optimistic.filter(
          (item) => item.command.messageId !== pending.command.messageId,
        ),
        pending,
      ],
    });
  }

  private save(pending: PendingMessage) {
    pending = {
      ...pending,
      submittedAt: pending.submittedAt ?? this.state.optimistic.find(
        (item) => item.command.messageId === pending.command.messageId,
      )?.submittedAt ?? new Date().toISOString(),
    };
    // Persist before dispatch: a storage failure must not leave an untraceable send.
    this.storage.setItem(this.key, JSON.stringify(pending));
    this.show(pending);
  }

  private acknowledge(command: MessageCommand, draft?: PendingMessage["draft"]) {
    // The native receipt confirms delivery; waiting for history would keep follow-ups locked.
    // A streamed confirmation may already have released this send and allowed a newer one.
    if (this.closed || this.state.pending?.command.commandId !== command.commandId) return;
    this.storage.removeItem(this.key);
    this.set({
      ...this.state,
      pending: null,
      accepted: command,
      acceptedDraft: draft,
      optimistic: this.state.optimistic.map((item) =>
        item.command.messageId === command.messageId ? { ...item, phase: "accepted" } : item,
      ),
    });
  }

  async send(
    command: MessageCommand,
    draft?: PendingMessage["draft"],
    options: {
      localAttachments?: readonly Photo[];
      prepare?: () => Promise<Pick<MessageCommand, "attachments" | "context">>;
      onPreparing?: () => void;
      onStaged?: () => void;
    } = {},
  ) {
    if (this.waitingToSend) throw new Error("A follow-up is already waiting for acceptance.");
    if (this.state.pending?.phase === "sending") {
      const previous = this.state.pending.command;
      this.waitingToSend = true;
      try {
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (
              this.closed ||
              !canSendChatMessage(this.state) ||
              this.state.pending?.phase === "unconfirmed"
            ) {
              release();
              reject(
                new Error(
                  "The previous message's acceptance is uncertain. Your follow-up draft is retained.",
                ),
              );
            } else if (!this.state.pending) {
              release();
              if (this.state.accepted?.messageId === previous.messageId) resolve();
              else
                reject(
                  new Error("The previous message was rejected. Your follow-up draft is retained."),
                );
            }
          };
          const release = this.subscribe(check);
          check();
        });
      } finally {
        this.waitingToSend = false;
      }
      if (this.state.projection) {
        const delivery = chatMessageCommand({
          thread: this.state.projection.thread,
          text: command.text,
          attachments: command.attachments,
          projection: this.state.projection,
        });
        command = {
          ...command,
          dispatchMode: delivery.dispatchMode,
          deliveryIntent: delivery.deliveryIntent,
        };
      }
    }
    if (this.closed || this.state.pending)
      throw new Error("Check the previous message's acceptance before sending again.");
    if (!canSendChatMessage(this.thread.getState()))
      throw new Error("Wait for Tot to reconnect before sending.");
    let dispatched = false;
    try {
      if (options.prepare) {
        // A restored upload returns to the draft, never to an attachment-free command retry.
        this.save({ command, phase: "uploading", draft, localAttachments: options.localAttachments });
        options.onPreparing?.();
        command = { ...command, ...await options.prepare() };
        if (this.closed) throw new Error("The conversation closed while preparing attachments. Your draft is retained.");
      }
      this.save({ command, phase: "sending", draft });
      options.onStaged?.();
      dispatched = true;
      await this.thread.dispatch(command);
      this.acknowledge(command, draft);
    } catch (error) {
      if (this.closed) throw error;
      // Re-read: the dispatch above can replace the pending send.
      if (dispatched && (this.state as ChatSessionState).pending?.command.commandId !== command.commandId) return;
      if (this.state.accepted?.messageId === command.messageId) return;
      if (dispatched && error instanceof ChatAcceptanceUnknown)
        this.save({ command, phase: "unconfirmed", draft });
      else {
        this.storage.removeItem(this.key);
        this.set({
          ...this.state,
          pending: null,
          optimistic: this.state.optimistic.filter(
            (item) => item.command.messageId !== command.messageId,
          ),
        });
      }
      if (!dispatched && error instanceof ChatAcceptanceUnknown)
        throw new Error("The attachment upload could not be confirmed. Your draft and attachments are retained; retry.", { cause: error });
      throw error;
    }
  }

  async reconcile() {
    const pending = this.state.pending;
    if (this.closed || !pending || pending.phase === "uploading") return false;
    const projection = await this.thread.rpc.request("orchestration.getThreadProjection", {
      threadId: this.thread.threadId,
    });
    if (this.closed) return false;
    if (projection.thread.id !== this.thread.threadId)
      throw new Error("The conversation identity changed.");
    if (
      !projection.messages.some((message) => message.id === pending.command.messageId) &&
      !projection.visibleTurnItems.some(
        ({ item }) => item.type === "user_message" && item.messageId === pending.command.messageId,
      )
    )
      return false;
    // A streamed confirmation may already have cleared this receipt and enabled a newer send.
    if (this.state.pending?.command.commandId !== pending.command.commandId)
      return this.state.accepted?.messageId === pending.command.messageId;
    this.storage.removeItem(this.key);
    this.set({
      ...this.state,
      pending: null,
      accepted: pending.command,
      acceptedDraft: pending.draft,
      optimistic: this.state.optimistic.map((item) =>
        item.command.messageId === pending.command.messageId
          ? { ...item, phase: "accepted" }
          : item,
      ),
    });
    return true;
  }

  /** Explicit user retry only: replay the original IDs against the native command receipt. */
  async retryPending() {
    const pending = this.state.pending;
    if (this.closed || !pending || pending.phase !== "unconfirmed") return;
    if (!canSendChatMessage(this.thread.getState()))
      throw new Error("Wait for Tot to reconnect before sending.");
    if (await this.reconcile()) return;
    if (
      this.closed ||
      this.state.pending?.command.commandId !== pending.command.commandId ||
      this.state.pending.phase !== "unconfirmed"
    )
      return;
    this.save({ ...pending, phase: "sending" });
    try {
      await this.thread.dispatch(pending.command);
      if (this.closed) return;
      this.acknowledge(pending.command, pending.draft);
    } catch (error) {
      if (this.closed) return;
      if (this.state.pending?.command.commandId !== pending.command.commandId) return;
      if (this.state.accepted?.messageId === pending.command.messageId) return;
      if (error instanceof ChatAcceptanceUnknown) this.save({ ...pending, phase: "unconfirmed" });
      else {
        this.storage.removeItem(this.key);
        this.set({
          ...this.state,
          pending: null,
          optimistic: this.state.optimistic.filter(
            (item) => item.command.messageId !== pending.command.messageId,
          ),
        });
      }
      throw error;
    }
  }

  close() {
    this.closed = true;
    this.set({ ...this.state });
    this.thread.stop();
    this.thread.rpc.close();
    this.release();
    this.releasePersonas();
    this.personas.close();
  }
}
