import { randomBytes, randomUUID } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { ChatCommand } from "./contracts.ts";
import type { ActAs } from "../act-as.ts";
import type { RoutineRun, RoutineRunner } from "../routines.ts";

type Pending = { threadId: string; messageId: string; at: string; startedAt?: string | null };
type Item = { type: string; runId?: string | null; streaming?: boolean; text?: unknown };
type Run = { id: string; status: string; userMessageId?: string | null; startedAt?: string | null };
const itemsOf = (projection: { turnItems?: unknown }) => (projection.turnItems ?? []) as Item[];
const runsOf = (projection: { runs?: unknown }) => (projection.runs ?? []) as Run[];
const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];
const FINISHED = ["completed", "failed", "interrupted", "cancelled"];

/**
 * Each Act As persona is its own bot: a private thread the host owns, opened with the persona's
 * skill and re-briefed whenever the skill changes. Messages go straight in; replies come back to
 * the user's conversation under the persona's name without Tot relaying them.
 */
export class PersonaThreads {
  private readonly main: T3ChatCoordinator;
  private readonly actAs: ActAs;
  private timer: ReturnType<typeof setInterval> | null = null;
  private checking = false;
  private starting = new Map<string, number>();
  private creating = new Map<string, Promise<string>>();

  constructor(main: T3ChatCoordinator, actAs: ActAs) {
    this.main = main;
    this.actAs = actAs;
    if (this.pendingIds().length) this.watch();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Several messages can wait on one persona (a reply to it and a routine, say); each is relayed.
  private pending(id: string) {
    const value = this.main.store.get<Pending[] | Pending>(`act-as-pending:${id}`);
    return Array.isArray(value) ? value : value ? [value] : [];
  }
  private pendingIds() {
    return this.actAs
      .list()
      .map((persona) => persona.id)
      .filter((id) => this.pending(id).length);
  }
  working(id: string) {
    return Boolean(this.starting.get(id)) || this.pending(id).length > 0;
  }

  activity(id: string) {
    return { working: this.working(id), startedAt: this.pending(id)[0]?.startedAt ?? null };
  }

  /** Persona-bound routines run in the persona's thread; their status follows its reply. */
  routineRunner(): RoutineRunner {
    return {
      ready: () => this.main.active() && Boolean(this.main.session()),
      start: async (run) => {
        const sent = await this.send(
          run.actAs!,
          `Scheduled routine "${run.title}", due ${run.scheduledFor} (${run.timeZone}):\n${run.prompt}`,
          `routine:${run.id}`,
        );
        if ("messageId" in sent && sent.messageId) this.main.store.set(`act-as-routine:${run.id}`, sent.messageId);
      },
      inspect: (run) => {
        const messageId = this.main.store.get<string>(`act-as-routine:${run.id}`);
        if (!messageId) return { status: "pending", error: null };
        const result = this.main.store.get<NonNullable<RoutineRun["outcome"]>>(`act-as-result:${messageId}`);
        if (result && !result.delivered) return {
          status: "unconfirmed", error: "The persona finished, but its outcome has not reached Tot chat. Delivery will retry.", outcome: result,
        };
        const outcome = this.main.store.get<string>(`act-as-outcome:${messageId}`);
        if (!outcome) return { status: "running", error: null };
        return outcome === "completed"
          ? { status: "succeeded", error: null, ...(result ? { outcome: result } : {}) }
          : { status: "failed", error: `The persona's run ended ${outcome}.`, ...(result ? { outcome: result } : {}) };
      },
    };
  }

  private async thread(id: string) {
    const existing = this.actAs.threadOf(id);
    if (existing) return existing;
    let pending = this.creating.get(id);
    if (!pending) {
      pending = this.createThread(id).finally(() => this.creating.delete(id));
      this.creating.set(id, pending);
    }
    return pending;
  }

  private async createThread(id: string) {
    const existing = this.actAs.threadOf(id);
    if (existing) return existing;
    const persona = this.actAs.get(id);
    const session = this.main.requireSession();
    const threadId = `tot-persona:${randomBytes(16).toString("hex")}`;
    const mode = session.selection.runtimeMode ?? "approval-required";
    await this.main.command({
      type: "thread.create",
      commandId: `create:${threadId}`,
      threadId,
      projectId: session.projectId,
      title: `Act As · ${persona.name}`,
      modelSelection: this.main.modelSelection(session.selection),
      runtimeMode: mode as Extract<ChatCommand, { type: "thread.create" }>["runtimeMode"],
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "system",
      creationSource: "server",
    } as ChatCommand);
    this.actAs.bindThread(id, threadId);
    return threadId;
  }

  /** Deliver one message to the persona's thread. Its skill goes first when new or changed. */
  async send(id: string, text: string, sourceMessageId?: string, sourceWorkId?: string) {
    if (sourceMessageId) {
      const key = `act-as-delivered:${sourceMessageId}`;
      if (this.main.store.get(key)) return { delivered: true, duplicate: true };
      this.main.store.set(key, true);
    }
    const persona = this.actAs.get(id);
    const session = this.main.requireSession();
    this.starting.set(id, (this.starting.get(id) ?? 0) + 1);
    this.actAs.changed();
    try {
      const threadId = await this.thread(id);
      const briefed = this.main.store.get<string>(`act-as-skill:${id}`);
      const brief =
        briefed === persona.updatedAt
          ? ""
          : `${briefed ? "Your skill was updated. Follow this version from now on.\n\n" : ""}${this.actAs.brief(persona)}`;
      const projection = await this.main.rpc.request("orchestration.getThreadProjection", { threadId });
      const active = runsOf(projection).some((run) => ACTIVE.includes(run.status));
      const messageId = randomUUID();
      this.main.nativeMcp.bindPersonaBrowser(threadId, messageId, sourceWorkId);
      await this.main.command({
        type: "message.dispatch",
        commandId: `act-as:${messageId}`,
        messageId,
        threadId,
        text: brief + text,
        attachments: [],
        createdBy: "user",
        creationSource: "server",
        modelSelection: this.main.modelSelection(session.selection),
        dispatchMode: active ? { type: "queue_after_active" } : { type: "start_immediately" },
      } as unknown as ChatCommand);
      this.main.store.set(`act-as-skill:${id}`, persona.updatedAt);
      this.main.store.set(`act-as-pending:${id}`, [
        ...this.pending(id),
        { threadId, messageId, at: new Date().toISOString() } satisfies Pending,
      ]);
      this.actAs.changed();
      this.watch();
      return {
        delivered: true,
        persona: persona.name,
        threadId,
        messageId,
        note: "Its reply will appear in the conversation under its name.",
      };
    } finally {
      const remaining = (this.starting.get(id) ?? 1) - 1;
      if (remaining) this.starting.set(id, remaining);
      else this.starting.delete(id);
      this.actAs.changed();
    }
  }

  /** Tot owns every persona: it can read any persona's thread at any time. */
  async read(id: string, limit = 20) {
    const persona = this.actAs.get(id);
    const threadId = this.actAs.threadOf(id);
    if (!threadId) return { persona: persona.name, started: false, messages: [] };
    const projection = await this.main.rpc.request("orchestration.getThreadProjection", { threadId });
    const messages = itemsOf(projection)
      .filter((item) => (item.type === "user_message" || item.type === "assistant_message") && typeof item.text === "string")
      .slice(-Math.min(Math.max(limit, 1), 50))
      .map((item) => {
        const text = String(item.text);
        return {
          from: item.type === "user_message" ? "to persona" : persona.name,
          text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text,
        };
      });
    return { persona: persona.name, threadId, working: this.working(id), messages };
  }

  private watch() {
    this.timer ??= setInterval(() => void this.check(), 2000);
    this.timer.unref?.();
  }

  /** Relays each finished run's reply into the user's conversation, once. */
  private async check() {
    if (this.checking) return;
    this.checking = true;
    try {
      const ids = this.pendingIds();
      if (!ids.length && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      for (const id of ids) {
        const name = this.actAs.list().find((persona) => persona.id === id)?.name ?? id;
        for (const pending of this.pending(id)) {
          const projection = await this.main.rpc
            .request("orchestration.getThreadProjection", { threadId: pending.threadId })
            .catch(() => null);
          if (!projection) continue;
          const run = runsOf(projection).find((item) => item.userMessageId === pending.messageId);
          if (!run) continue;
          if (run.startedAt && run.startedAt !== pending.startedAt) {
            this.main.store.set(`act-as-pending:${id}`, this.pending(id).map(item =>
              item.messageId === pending.messageId ? { ...item, startedAt: run.startedAt } : item));
            this.actAs.changed();
          }
          if (!FINISHED.includes(run.status)) continue;
          const reply = itemsOf(projection)
            .filter((item) => item.type === "assistant_message" && item.runId === run.id && !item.streaming && typeof item.text === "string")
            .map((item) => String(item.text).trim())
            .filter(Boolean)
            .join("\n\n");
          const text =
            run.status === "completed"
              ? reply || `${name} finished without a reply.`
              : `${name} could not finish (${run.status}).${reply ? `\n\n${reply}` : ""}`;
          const result = { text, runId: run.id, messageId: `act-as-reply:${run.id}`, delivered: false };
          this.main.store.set(`act-as-result:${pending.messageId}`, result);
          const relayed = await this.main
            .recordFact({ messageId: `act-as-reply:${run.id}`, text: `[[act-as:${id}]]\n\n${text}`, attempt: 1 })
            .catch(() => null);
          if (!relayed) continue;
          this.main.store.transaction(() => {
            this.main.store.set(`act-as-result:${pending.messageId}`, { ...result, delivered: true });
            this.main.store.set(`act-as-outcome:${pending.messageId}`, run.status === "completed" && !reply ? "empty-reply" : run.status);
            this.main.store.set(
              `act-as-pending:${id}`,
              this.pending(id).filter((item) => item.messageId !== pending.messageId),
            );
          });
          this.actAs.changed();
        }
      }
    } finally {
      this.checking = false;
    }
  }
}
