import type { Photo } from "../api.ts";
import type { ChatCommand, ChatProjection } from "../../../../src/chat/contracts.ts";
import { ChatAcceptanceUnknown, ChatRpc } from "./rpc.ts";
import { canSendChatMessage, ChatThreadStore, type ChatThreadState } from "./thread.ts";
import { PersonaOutbox, type PersonaSend, type ReadPersonaAcceptance } from "./persona-outbox.ts";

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
  pendingSends: PendingMessage[];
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
  if (state.pendingSends.some((item) => item.phase === "sending" || item.phase === "accepted"))
    return true;
  if (!state.accepted) return false;
  const message = state.projection?.messages.find((item) => item.id === state.accepted!.messageId);
  const run = state.projection?.runs.findLast(
    (item) => item.id === message?.runId || item.userMessageId === state.accepted!.messageId,
  );
  if (run) return ["queued", "preparing", "starting", "running", "waiting"].includes(run.status);
  return Boolean(
    message ||
    state.optimistic.some((item) => item.command.messageId === state.accepted!.messageId),
  );
}

export function activeChatRun(
  projection: Pick<NonNullable<ChatThreadState["projection"]>, "runs"> | null,
) {
  return (
    projection?.runs.findLast((run) =>
      ["preparing", "starting", "running", "waiting"].includes(run.status),
    ) ?? null
  );
}

export function foregroundChatRun(projection: ChatThreadState["projection"], includeQueued = false) {
  const run = activeChatRun(projection) ??
    (includeQueued ? projection?.runs.findLast((item) => item.status === "queued") : undefined);
  if (!run || !projection) return null;
  const notification = projection.messages.find((item) => item.id === run.userMessageId)?.notification;
  if (
    notification?.source.kind === "background_task" &&
    notification.summary.endsWith(" follow-through") &&
    !projection.messages.some(
      (item) => item.runId === run.id && item.role === "user" && item.createdBy === "user" && !item.notification,
    )
  )
    return null;
  return run;
}

export function chatMessageCommand(input: {
  thread: ChatProjection["thread"];
  text: string;
  attachments: MessageCommand["attachments"];
  projection?: ChatProjection | null;
}): MessageCommand {
  const active = activeChatRun(input.projection ?? null);
  const activeMessage = input.projection?.messages.find(
    (message) => message.id === active?.userMessageId,
  );
  // Match T3's composer guard (MIT; backend/LICENSE). Queue during
  // compaction so acceptance does not depend on provider steering support.
  const compactCommand = (message: { text: string; attachments: readonly unknown[] }) =>
    message.attachments.length === 0 && message.text.trim().toLowerCase() === "/compact";
  const queue =
    active &&
    (active.status !== "running" ||
      compactCommand(input) ||
      (activeMessage && compactCommand(activeMessage)) ||
      input.projection?.turnItems.some(
        (item) =>
          item.runId === active.id && item.type === "compaction" && item.status === "running",
      ));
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
    ...(!queue && !compactCommand(input)
      ? { deliveryIntent: "auto" as const, preserveActiveModel: true }
      : {}),
    dispatchMode: queue
      ? { type: "queue_after_active" }
      : active
        ? { type: "steer_active", targetRunId: active.id }
        : { type: "start_immediately" },
  };
}

/** Independent durable receipts keep delivery uncertainty out of the next draft. */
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
  private observationTimer: ReturnType<typeof setTimeout> | undefined;
  private observingDelivery = false;
  private observationDelay = 0;
  private retries = new Map<string, Promise<void>>();
  private order = new Map<string, number>();
  private acceptedOrder = -1;
  private prepareDispatch?: (command: MessageCommand) => Promise<void>;

  constructor(
    environmentId: string,
    threadId: string,
    rpc: ChatRpc,
    storage: Storage,
    readPersonaAcceptance?: ReadPersonaAcceptance,
  ) {
    this.environmentId = environmentId;
    this.thread = new ChatThreadStore(threadId, rpc);
    this.storage = storage;
    this.key = `tot:chat-outbox:${environmentId}:${threadId}`;
    this.personas = new PersonaOutbox(
      storage,
      `tot:persona-pending:${environmentId}:${threadId}`,
      threadId,
      readPersonaAcceptance,
    );
    const legacy = `tot:chat-pending:${environmentId}:${threadId}`;
    let pendingSends: PendingMessage[] = [];
    try {
      const saved = JSON.parse(storage.getItem(this.key) ?? storage.getItem(legacy) ?? "null");
      const receipts = Array.isArray(saved) ? saved : (saved?.receipts ?? (saved ? [saved] : []));
      if (Array.isArray(receipts))
        pendingSends = receipts
          .filter(
            (item) =>
              item?.command?.type === "message.dispatch" &&
              item.command.threadId === threadId &&
              typeof item.command.commandId === "string" &&
              typeof item.command.messageId === "string" &&
              typeof item.command.text === "string" &&
              Array.isArray(item.command.attachments),
          )
          .map((item) => ({
            command: item.command,
            draft: item.draft,
            submittedAt: typeof item.submittedAt === "string" ? item.submittedAt : undefined,
            phase:
              item.phase === "uploading"
                ? "uploading"
                : item.phase === "accepted"
                  ? "accepted"
                  : "unconfirmed",
          }));
      if (pendingSends.length && !storage.getItem(this.key)) {
        this.persist(pendingSends);
        storage.removeItem(legacy);
      }
    } catch {
      /* Invalid local receipts never create a command. */
    }
    for (const item of pendingSends) this.order.set(item.command.commandId, this.order.size);
    this.restoredUpload = pendingSends.some((item) => item.phase === "uploading");
    this.state = {
      ...this.thread.getState(),
      pending: pendingSends[0] ?? null,
      pendingSends,
      optimistic: [...pendingSends, ...this.personas.getState()],
      accepted: null,
      personaSends: this.personas.getState(),
    };
    this.releasePersonas = this.personas.subscribe(() => {
      const visible = new Set(this.state.projection?.messages.map((message) => message.id));
      const oldIds = new Set(this.state.personaSends.map((item) => item.command.messageId));
      this.set({
        ...this.state,
        personaSends: this.personas.getState(),
        optimistic: [
          ...this.state.optimistic.filter((item) => !oldIds.has(item.command.messageId)),
          ...this.personas.getState().filter((item) => !visible.has(item.command.messageId)),
        ],
      });
      this.personas.observe(visible);
    });
    this.release = this.thread.subscribe(() => {
      const projection = this.thread.getState().projection;
      this.confirm(projection);
      const visible = new Set(
        projection?.visibleTurnItems.flatMap(({ item }) =>
          item.type === "user_message" ? [item.messageId] : [],
        ),
      );
      const previous = this.state.optimistic;
      const optimistic = previous.filter((item) => !visible.has(item.command.messageId));
      this.set({
        ...this.state,
        ...this.thread.getState(),
        optimistic: optimistic.length === previous.length ? previous : optimistic,
      });
      this.personas.observe(new Set(projection?.messages.map((message) => message.id)));
    });
  }

  getState = () => this.state;
  prepareInput(prepare: (command: MessageCommand) => Promise<void>) {
    this.prepareDispatch = prepare;
    return () => {
      if (this.prepareDispatch === prepare) this.prepareDispatch = undefined;
    };
  }
  recoverPreparing() {
    if (!this.restoredUpload) return null;
    const pending = this.state.pendingSends.find((item) => item.phase === "uploading");
    if (!pending) return null;
    this.remove(pending.command);
    this.restoredUpload = this.state.pendingSends.some((item) => item.phase === "uploading");
    return pending;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private hasUnconfirmed(state: ChatSessionState) {
    return (
      state.pendingSends.some((item) => item.phase === "unconfirmed") ||
      this.personas.hasUnconfirmed()
    );
  }
  private set(state: ChatSessionState) {
    if (
      !state.connected ||
      !this.hasUnconfirmed(state) ||
      this.closed
    ) {
      clearTimeout(this.observationTimer);
      this.observationTimer = undefined;
      this.observationDelay = 0;
    }
    this.state = state;
    for (const listener of this.listeners) listener();
    this.observeDelivery();
  }
  private observeDelivery() {
    if (
      this.closed ||
      !this.state.connected ||
      !this.hasUnconfirmed(this.state) ||
      this.observingDelivery ||
      this.observationTimer !== undefined
    )
      return;
    // Observation never resends a command, and never occupies the composer.
    this.observationTimer = setTimeout(() => {
      this.observationTimer = undefined;
      this.observingDelivery = true;
      void Promise.allSettled([this.reconcile(), this.personas.reconcile()])
        .finally(() => {
          this.observingDelivery = false;
          this.observationDelay = Math.min(15000, Math.max(1000, this.observationDelay * 2));
          this.observeDelivery();
        });
    }, this.observationDelay);
  }
  private persist(items: PendingMessage[]) {
    if (items.length) this.storage.setItem(this.key, JSON.stringify(items));
    else this.storage.removeItem(this.key);
  }
  private save(pending: PendingMessage) {
    const old = this.state.pendingSends.find(
      (item) => item.command.commandId === pending.command.commandId,
    );
    pending = {
      ...pending,
      submittedAt: pending.submittedAt ?? old?.submittedAt ?? new Date().toISOString(),
    };
    const items = old
      ? this.state.pendingSends.map((item) => (item === old ? pending : item))
      : [...this.state.pendingSends, pending];
    // Persist all exact identities before releasing any draft or dispatching.
    this.persist(items);
    if (!this.order.has(pending.command.commandId))
      this.order.set(pending.command.commandId, this.order.size);
    this.set({
      ...this.state,
      pending: items[0] ?? null,
      pendingSends: items,
      optimistic: old
        ? this.state.optimistic.map((item) =>
            item.command.messageId === pending.command.messageId ? pending : item,
          )
        : [...this.state.optimistic, pending],
    });
  }
  private remove(command: MessageCommand, accepted = false, draft?: PendingMessage["draft"]) {
    const items = this.state.pendingSends.filter(
      (item) => item.command.commandId !== command.commandId,
    );
    this.persist(items);
    const order = this.order.get(command.commandId) ?? -1;
    const newest = accepted && order >= this.acceptedOrder;
    if (newest) this.acceptedOrder = order;
    this.set({
      ...this.state,
      pending: items[0] ?? null,
      pendingSends: items,
      accepted: newest ? command : this.state.accepted,
      acceptedDraft: newest ? draft : this.state.acceptedDraft,
      optimistic: this.state.optimistic.flatMap((item) =>
        item.command.messageId !== command.messageId
          ? [item]
          : accepted
            ? [{ ...item, phase: "accepted" as const }]
            : [],
      ),
    });
  }
  private acknowledge(command: MessageCommand, draft?: PendingMessage["draft"]) {
    if (
      this.closed ||
      !this.state.pendingSends.some((item) => item.command.commandId === command.commandId)
    )
      return;
    this.remove(command, true, draft);
  }
  private confirm(projection: ChatThreadState["projection"]) {
    const visible = new Set([
      ...(projection?.messages.map((item) => item.id) ?? []),
      ...(projection?.visibleTurnItems.flatMap(({ item }) =>
        item.type === "user_message" ? [item.messageId] : [],
      ) ?? []),
    ]);
    for (const pending of this.state.pendingSends)
      if (pending.phase !== "uploading" && visible.has(pending.command.messageId))
        this.acknowledge(pending.command, pending.draft);
    return visible;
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
    if (this.closed) throw new Error("The conversation closed. Your draft is retained.");
    if (
      this.state.pendingSends.some(
        (item) =>
          item.command.commandId === command.commandId ||
          item.command.messageId === command.messageId,
      )
    )
      throw new Error("This message already has a delivery receipt.");
    if (options.prepare && this.state.pendingSends.some((item) => item.phase === "uploading"))
      throw new Error("Wait for the previous message's attachments to finish preparing.");
    if (!canSendChatMessage(this.thread.getState()))
      throw new Error("Wait for Tot to reconnect before sending.");
    let dispatched = false;
    try {
      if (options.prepare) {
        this.save({
          command,
          phase: "uploading",
          draft,
          localAttachments: options.localAttachments,
        });
        options.onPreparing?.();
        command = { ...command, ...(await options.prepare()) };
        if (this.closed)
          throw new Error(
            "The conversation closed while preparing attachments. Your draft is retained.",
          );
      }
      this.save({ command, phase: "sending", draft });
      options.onStaged?.();
      if (this.prepareDispatch) await this.prepareDispatch(command);
      if (this.closed)
        throw new Error("The conversation closed before sending. Your draft is retained.");
      dispatched = true;
      await this.thread.dispatch(command);
      this.acknowledge(command, draft);
    } catch (error) {
      if (this.closed) throw error;
      if (
        dispatched &&
        !this.state.pendingSends.some((item) => item.command.commandId === command.commandId)
      )
        return;
      if (dispatched && error instanceof ChatAcceptanceUnknown)
        this.save({ command, phase: "unconfirmed", draft });
      else this.remove(command);
      if (!dispatched && error instanceof ChatAcceptanceUnknown)
        throw new Error(
          "The attachment upload could not be confirmed. Your draft and attachments are retained; retry.",
          { cause: error },
        );
      throw error;
    }
  }

  async sendVoiceTurn(id: string, text: string, { defer = false } = {}) {
    const command: MessageCommand = {
      type: "message.dispatch",
      commandId: `tot-voice:${id}`,
      messageId: id,
      threadId: this.thread.threadId,
      text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      preserveActiveModel: true,
      dispatchMode: { type: "queue_after_active" },
    };
    const draft = { text, photoIds: [] };
    const retain = () => {
      if (!this.closed && !this.state.pendingSends.some((item) => item.command.messageId === id))
        this.save({ command, draft, phase: "unconfirmed" });
    };
    if (defer) {
      retain();
      return;
    }
    try {
      await this.send(command, draft);
    } catch (error) {
      retain();
      throw error;
    }
  }

  async reconcile(messageId?: string) {
    if (this.closed || !this.state.pendingSends.some((item) => item.phase !== "uploading"))
      return false;
    const projection = await this.thread.rpc.request("orchestration.getThreadProjection", {
      threadId: this.thread.threadId,
    });
    if (this.closed) return false;
    if (projection.thread.id !== this.thread.threadId)
      throw new Error("The conversation identity changed.");
    const before = this.state.pendingSends.length;
    // Same boundary as thread.ts: unknown future item kinds are not rendered.
    const visible = this.confirm(projection as unknown as ChatThreadState["projection"]);
    return messageId ? visible.has(messageId) : this.state.pendingSends.length < before;
  }
  /** Only explicit retry replays an original ID; concurrent clicks join the same attempt. */
  retryPending(messageId?: string): Promise<void> {
    if (messageId && this.retries.has(messageId)) return this.retries.get(messageId)!;
    const pending = this.state.pendingSends.find(
      (item) =>
        item.phase === "unconfirmed" && (!messageId || item.command.messageId === messageId),
    );
    if (this.closed || !pending) return Promise.resolve();
    const active = this.retries.get(pending.command.messageId);
    if (active) return active;
    const attempt = this.retry(pending).finally(() =>
      this.retries.delete(pending.command.messageId),
    );
    this.retries.set(pending.command.messageId, attempt);
    return attempt;
  }
  private async retry(pending: PendingMessage) {
    if (!canSendChatMessage(this.thread.getState()))
      throw new Error("Wait for Tot to reconnect before sending.");
    if (await this.reconcile(pending.command.messageId)) return;
    if (
      this.closed ||
      !this.state.pendingSends.some(
        (item) =>
          item.command.commandId === pending.command.commandId && item.phase === "unconfirmed",
      )
    )
      return;
    this.save({ ...pending, phase: "sending" });
    try {
      if (this.prepareDispatch) await this.prepareDispatch(pending.command);
      if (this.closed) return;
      await this.thread.dispatch(pending.command);
      this.acknowledge(pending.command, pending.draft);
    } catch (error) {
      if (
        this.closed ||
        !this.state.pendingSends.some(
          (item) => item.command.commandId === pending.command.commandId,
        )
      )
        return;
      if (error instanceof ChatAcceptanceUnknown) this.save({ ...pending, phase: "unconfirmed" });
      else this.remove(pending.command);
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
