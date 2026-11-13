import { messageClientToken } from "@/lib/work-area-client";
import { machineStorageKey } from "@/lib/machines";
import {
  post,
  type ChatMessage,
  type Photo,
  type ReplyScope,
  type TotState,
  type Work,
} from "@/lib/api";

const ACK_TIMEOUT_MS = 30000;
export type OutgoingDraft = {
  text: string;
  photos: Photo[];
  replyTo: ReplyScope | null;
  goalWorkId?: string;
};
export type OutgoingMessage = OutgoingDraft & {
  id: string;
  scope: string;
  createdAt: string;
  status: "sending" | "unconfirmed" | "accepted";
  error?: string;
};

export const scopeOf = (state: Pick<TotState, "instanceId" | "connection" | "selection"> | null) =>
  state?.connection
    ? JSON.stringify([
        state.instanceId,
        state.connection.endpoint,
        state.connection.environmentId,
        state.selection?.providerId,
        state.selection?.modelId,
      ])
    : "";
export const outgoingFingerprint = (draft: OutgoingDraft) =>
  JSON.stringify([
    draft.text.trim(),
    draft.photos.map((photo) => photo.id),
    draft.replyTo,
    draft.goalWorkId ?? null,
  ]);
const canonicalText = (entry: OutgoingDraft) => entry.text.trim();
/** The text earlier services injected for attachment-only messages. Saved outbox entries and old records may still carry it. */
const LEGACY_ATTACHMENT_TEXT = "Please look at the attached photo(s).";
/** What a durable record of this entry may say: its trimmed text, or for attachment-only entries also the legacy injected text. */
const acceptsText = (entry: OutgoingDraft, text: string) =>
  text === canonicalText(entry) ||
  (!canonicalText(entry) && entry.photos.length > 0 && text === LEGACY_ATTACHMENT_TEXT);
export function matchesOutgoingMessage(entry: OutgoingMessage, message: ChatMessage) {
  const reply = message.reply_to
    ? message.reply_to.kind === "group"
      ? { kind: "group", messageId: message.reply_to.messageId, workId: message.reply_to.workId }
      : { kind: "message", messageId: message.reply_to.messageId }
    : message.reply_to_message_id
      ? { kind: "message", messageId: message.reply_to_message_id }
      : null;
  return (
    message.id === entry.id &&
    message.role === "user" &&
    acceptsText(entry, message.text) &&
    JSON.stringify(message.photos?.map((photo) => photo.id) ?? []) ===
      JSON.stringify(entry.photos.map((photo) => photo.id)) &&
    JSON.stringify(reply) === JSON.stringify(entry.replyTo)
  );
}
export function savedOutgoing(key: string): OutgoingMessage[] {
  try {
    const saved: OutgoingMessage[] = JSON.parse(localStorage.getItem(key) ?? "[]");
    return saved
      .filter(
        (entry) =>
          entry.id && entry.scope && typeof entry.text === "string" && Array.isArray(entry.photos),
      )
      .map((entry) =>
        entry.status === "sending"
          ? {
              ...entry,
              status: "unconfirmed",
              error: "Confirmation was interrupted. Retry uses the same request.",
            }
          : entry,
      );
  } catch {
    return [];
  }
}

/** What the outbox needs to know about the durable transcript. */
export type DurableView = {
  snapshot: Pick<TotState, "instanceId" | "connection" | "selection"> | null;
  messageById: ReadonlyMap<string, ChatMessage>;
};

// T3's local echo pattern: stage real content before dispatch and retire only its exact durable ID.
// The outbox is plain state owned by the client store; the persisted key and entry shape are unchanged.
export class Outbox {
  entries: OutgoingMessage[];
  private readonly requests = new Map<string, Promise<void>>();
  private readonly durable: () => DurableView;
  private readonly onChange: () => void;
  constructor(durable: () => DurableView, onChange: () => void) {
    this.durable = durable;
    this.onChange = onChange;
    this.entries = savedOutgoing(machineStorageKey("tot:outgoingMessages"));
  }

  private replace(next: OutgoingMessage[]) {
    this.entries = next;
    localStorage.setItem(machineStorageKey("tot:outgoingMessages"), JSON.stringify(next));
    this.onChange();
  }

  acknowledged(entry: OutgoingMessage) {
    const { snapshot, messageById } = this.durable();
    if (scopeOf(snapshot) !== entry.scope) return false;
    const message = messageById.get(entry.id);
    return Boolean(message && matchesOutgoingMessage(entry, message));
  }

  /** Retires every entry the durable transcript now confirms. */
  prune() {
    const next = this.entries.filter((entry) => !this.acknowledged(entry));
    if (next.length !== this.entries.length) this.replace(next);
  }

  /** Entries for the current connection that the transcript has not yet confirmed. */
  pending() {
    const scope = scopeOf(this.durable().snapshot);
    return this.entries.filter((entry) => entry.scope === scope && !this.acknowledged(entry));
  }

  private dispatch(entry: OutgoingMessage) {
    const existing = this.requests.get(entry.id);
    if (existing) return existing;
    const request = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ACK_TIMEOUT_MS);
      try {
        const { snapshot, messageById } = this.durable();
        if (scopeOf(snapshot) !== entry.scope)
          throw new Error("Return to this message’s connection and model before retrying.");
        const collision = messageById.get(entry.id);
        if (collision && !matchesOutgoingMessage(entry, collision))
          throw new Error(
            "This saved request has different content. Send the kept draft as a new request.",
          );
        const work = await post<Work>(
          "/api/message",
          {
            id: entry.id,
            text: entry.text,
            photos: entry.photos.map((photo) => photo.id),
            replyTo: entry.replyTo,
            goalWorkId: entry.goalWorkId,
            clientToken: await messageClientToken(),
          },
          controller.signal,
        );
        if (work.id !== entry.id || !acceptsText(entry, work.request))
          throw new Error(
            "The acknowledgement did not match this message. Its confirmation is still unknown.",
          );
        this.replace(
          this.entries.map((item) =>
            item.id === entry.id ? { ...item, status: "accepted", error: undefined } : item,
          ),
        );
      } catch (error) {
        if (this.acknowledged(entry)) return;
        const message =
          error instanceof Error && error.name !== "AbortError"
            ? error.message
            : "Confirmation timed out. Retry uses the same request.";
        this.replace(
          this.entries.map((item) =>
            item.id === entry.id ? { ...item, status: "unconfirmed", error: message } : item,
          ),
        );
        throw new Error(message);
      } finally {
        clearTimeout(timer);
      }
    })().finally(() => this.requests.delete(entry.id));
    this.requests.set(entry.id, request);
    return request;
  }

  send(draft: OutgoingDraft, onStaged: (entry: OutgoingMessage) => void) {
    const { snapshot, messageById } = this.durable();
    const scope = scopeOf(snapshot);
    const retry = this.entries.find(
      (entry) =>
        entry.scope === scope &&
        entry.status === "unconfirmed" &&
        outgoingFingerprint(entry) === outgoingFingerprint(draft) &&
        !(messageById.has(entry.id) && !matchesOutgoingMessage(entry, messageById.get(entry.id)!)),
    );
    const entry: OutgoingMessage = retry
      ? { ...retry, status: "sending", error: undefined }
      : {
          ...draft,
          text: draft.text.trim(),
          id: crypto.randomUUID(),
          scope,
          createdAt: new Date().toISOString(),
          status: "sending",
        };
    this.replace([...this.entries.filter((item) => item.id !== entry.id), entry]);
    onStaged(entry);
    return this.dispatch(entry);
  }

  retry(id: string) {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) return Promise.resolve();
    this.replace(
      this.entries.map((item) =>
        item.id === id ? { ...item, status: "sending", error: undefined } : item,
      ),
    );
    return this.dispatch(entry);
  }
}

/** The transcript row a pending outgoing entry shows while the durable message is not yet confirmed. */
export function outgoingEcho(
  entry: OutgoingMessage,
  durable: ReadonlyMap<string, ChatMessage>,
): ChatMessage {
  return {
    id: durable.has(entry.id) ? `unconfirmed:${entry.id}` : entry.id,
    role: "user",
    text: entry.text,
    created_at: entry.createdAt,
    photos: entry.photos,
    reply_to_message_id: entry.replyTo?.messageId,
    reply_to: entry.replyTo,
    localDelivery: entry.status,
    localError: entry.error,
    localRequestId: entry.id,
  };
}
