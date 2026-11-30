import type { PendingMessage } from "./session.ts";

export type PersonaSend = PendingMessage & {
  recipient: {
    id: string;
    name: string;
    text: string;
    replyTo?: string;
    participants?: string[];
    projectBot?: true;
  };
  awaitingActivity?: true;
};
export const isProjectBotRecipient = (recipient: PersonaSend["recipient"]) =>
  recipient.projectBot === true || recipient.id.startsWith("project:");

type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
export type ReadPersonaAcceptance = (item: PersonaSend) => Promise<boolean>;
export const isPersonaDeliveryTimeout = (error: unknown) =>
  error instanceof DOMException && error.name === "TimeoutError";

/** Persona HTTP delivery has its own receipt; it must never retry through Tot's turn transport. */
export class PersonaOutbox {
  private items: PersonaSend[] = [];
  private listeners = new Set<() => void>();
  private inFlight = new Map<string, Promise<void>>();
  private closed = false;
  private storage: Storage;
  private key: string;
  private threadId: string;
  private readAcceptance?: ReadPersonaAcceptance;
  constructor(
    storage: Storage,
    key: string,
    threadId: string,
    readAcceptance?: ReadPersonaAcceptance,
  ) {
    this.storage = storage;
    this.key = key;
    this.threadId = threadId;
    this.readAcceptance = readAcceptance;
    try {
      const saved = JSON.parse(storage.getItem(key) ?? "[]");
      if (Array.isArray(saved))
        this.items = saved
          .filter(
            (item) =>
              item?.command?.type === "message.dispatch" &&
              item.command.threadId === threadId &&
              typeof item.command.messageId === "string" &&
              typeof item.command.text === "string" &&
              Array.isArray(item.command.attachments) &&
              typeof item.recipient?.id === "string" &&
              typeof item.recipient.name === "string" &&
              typeof item.recipient.text === "string" &&
              (item.recipient.participants === undefined ||
                (Array.isArray(item.recipient.participants) &&
                  item.recipient.participants.every((id: unknown) => typeof id === "string"))) &&
              (item.recipient.replyTo === undefined || typeof item.recipient.replyTo === "string"),
          )
          .map((item) => ({ ...item, phase: "unconfirmed" }));
    } catch {
      /* An unreadable receipt never launches a request. */
    }
  }
  getState = () => this.items;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private save(items: PersonaSend[]) {
    // Persist before changing the composer or making a request. Accepted rows only bridge client replay or refresh.
    const pending = items.filter((item) => item.phase !== "accepted");
    if (pending.length) this.storage.setItem(this.key, JSON.stringify(pending));
    else this.storage.removeItem(this.key);
    this.items = items;
    for (const listener of this.listeners) listener();
  }
  stage(item: PersonaSend) {
    if (this.closed) throw new Error("The conversation closed. Your draft is retained.");
    if (item.command.threadId !== this.threadId)
      throw new Error("The conversation identity changed.");
    if (this.items.some((old) => old.command.messageId === item.command.messageId))
      throw new Error("This message already has a delivery receipt.");
    this.save([
      ...this.items,
      { ...item, phase: "sending", submittedAt: new Date().toISOString() },
    ]);
  }
  observe(visible: Set<string>) {
    const next = this.items.filter(
      (item) =>
        item.phase !== "accepted" || item.awaitingActivity || !visible.has(item.command.messageId),
    );
    if (next.length !== this.items.length) this.save(next);
  }
  activityRefreshed(messageIds: ReadonlySet<string>) {
    if (this.closed) return;
    const received = (item: PersonaSend) =>
      item.phase === "accepted" && item.awaitingActivity && messageIds.has(item.command.messageId);
    if (this.items.some(received))
      this.save(this.items.map((item) => received(item) ? { ...item, awaitingActivity: undefined } : item));
  }
  private update(messageId: string, phase: PersonaSend["phase"]) {
    if (this.closed || !this.items.some((item) =>
      item.command.messageId === messageId && item.phase !== "accepted",
    ))
      return false;
    this.save(
      this.items.map((item) =>
        item.command.messageId === messageId
          ? {
              ...item,
              phase,
              ...(phase === "accepted" && isProjectBotRecipient(item.recipient)
                ? { awaitingActivity: true }
                : {}),
            }
          : item,
      ),
    );
    return true;
  }
  private async verifyAcceptance(item: PersonaSend) {
    if (!this.readAcceptance || this.closed) return false;
    const accepted = await this.readAcceptance(item).catch(() => false);
    if (accepted) this.update(item.command.messageId, "accepted");
    return accepted;
  }
  hasUnconfirmed() {
    return Boolean(this.readAcceptance) && this.items.some((item) => item.phase === "unconfirmed");
  }
  async reconcile() {
    if (!this.hasUnconfirmed()) return;
    await Promise.all(this.items
      .filter((item) => item.phase === "unconfirmed")
      .map((item) => this.verifyAcceptance(item)));
  }
  deliver(messageId: string, send: (item: PersonaSend) => Promise<unknown>) {
    if (this.closed) return Promise.reject(new Error("The conversation closed."));
    const active = this.inFlight.get(messageId);
    if (active) return active;
    const item = this.items.find((item) => item.command.messageId === messageId);
    if (!item || item.phase === "accepted") return Promise.resolve();
    this.update(messageId, "sending");
    const attempt = Promise.resolve()
      .then(async () => {
        if (item.phase === "unconfirmed" && await this.verifyAcceptance(item)) return;
        if (this.closed) throw new Error("The conversation closed before sending.");
        if (!this.items.some((current) =>
          current.command.messageId === messageId && current.phase !== "accepted",
        )) return;
        try {
          await send(item);
          this.update(messageId, "accepted");
        } catch (error) {
          if (await this.verifyAcceptance(item)) return;
          if (this.update(messageId, "unconfirmed") || this.closed) throw error;
        }
      })
      .finally(() => {
        this.inFlight.delete(messageId);
      });
    this.inFlight.set(messageId, attempt);
    return attempt;
  }
  close() {
    this.closed = true;
    this.listeners.clear();
  }
}
