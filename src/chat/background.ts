import { createHash } from "node:crypto";
import { T3ChatCoordinator } from "./coordinator.ts";
import { automationPaused } from "./automation-pause.ts";
import type { ChatCommand } from "./contracts.ts";
import { taskSubject } from "../worker-facts.ts";
import { backgroundOutcomes } from "./background-outcomes.ts";
import { acknowledgeAnsweredResult, taskReportNarrative } from "../task-reports.ts";

/** The completed or failed report of exactly this worker run, if its result was captured. */
function runResultReport(
  store: BackgroundWork["main"]["store"],
  event: { workId: string; environmentId: string; threadId: string; runId: string },
) {
  const row = store.db
    .prepare(
      `SELECT key FROM settings WHERE key GLOB 'worker-report:*'
       AND json_extract(value,'$.event.update.kind') IN ('completed','failed')
       AND json_extract(value,'$.event.workId')=? AND json_extract(value,'$.event.environmentId')=?
       AND json_extract(value,'$.event.threadId')=? AND json_extract(value,'$.event.runId')=? LIMIT 1`,
    )
    .get(event.workId, event.environmentId, event.threadId, event.runId);
  const key = row ? (String(row.key) as `worker-report:${string}`) : null;
  const report = key ? store.get(key) : null;
  return key && report ? { key, report } : null;
}

/** One private coordination thread, independently scheduled from the user's conversation. */
export class BackgroundWork {
  readonly main: T3ChatCoordinator;
  readonly coordinator: T3ChatCoordinator;
  private starting: Promise<void> | null = null;
  private flushing = false;

  constructor(
    main: T3ChatCoordinator,
    directory: string,
    origin: string,
    notify: (topics?: string[]) => void,
  ) {
    this.main = main;
    this.coordinator = new T3ChatCoordinator(
      main.store,
      main.worker,
      directory,
      origin,
      notify,
      true,
    );
    this.coordinator.onBackgroundResult = (workId, text, messageId) => {
      const key = `chat-background-result:${workId}` as const;
      const scope = main.store.get(`chat-background-control:${workId}`);
      if (!scope) return;
      if (!main.store.get(key)?.delivered)
        main.store.set(key, {
          text: text.slice(0, 4000),
          messageId,
          parentSessionId: scope.parentSessionId,
          parentEpoch: scope.parentEpoch,
        });
    };
  }

  initialize() {
    return (this.starting ??= this.prepare().finally(() => {
      this.starting = null;
    }));
  }

  private async prepare() {
    const parent = this.main.session();
    if (
      !parent ||
      !this.main.active() ||
      automationPaused(this.main.store, parent) ||
      this.main.worker.connection()?.owner !== "tot"
    )
      return;
    const id = `tot-background:${createHash("sha256").update(`${parent.id}:${parent.epoch}`).digest("hex").slice(0, 32)}`;
    if (this.coordinator.session()?.id !== id) {
      const now = new Date().toISOString();
      const mode = parent.selection.runtimeMode ?? "approval-required";
      if (!["approval-required", "auto-accept-edits", "auto", "full-access"].includes(mode))
        throw new Error("The background thread cannot inherit an unknown execution policy.");
      const key = `chat-background-create:${id}` as const;
      const creation = this.main.store.get(key) ?? {
        selection: parent.selection,
        command: {
          type: "thread.create",
          commandId: `create:${id}`,
          threadId: id,
          projectId: parent.projectId,
          title: "Tot background coordination",
          modelSelection: this.main.modelSelection(parent.selection),
          runtimeMode: mode as Extract<ChatCommand, { type: "thread.create" }>["runtimeMode"],
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "system",
          creationSource: "server",
        } as const,
      };
      this.main.store.set(key, creation);
      await this.main.command(creation.command);
      this.main.store.transaction(() => {
        this.main.store.set("chat-background-parent", {
          sessionId: parent.id,
          epoch: parent.epoch,
        });
        this.coordinator.saveSession({
          id,
          backend: "tot-t3",
          projectId: parent.projectId,
          environmentId: parent.environmentId,
          selection: creation.selection,
          threadId: id,
          epoch: id,
          state: "unverified",
          activeInputId: null,
          activeRunId: null,
          createdAt: now,
          updatedAt: now,
        });
        this.main.store.set("chat-background-session", id);
      });
    }
    const current = this.coordinator.session();
    if (
      current?.state === "idle" &&
      JSON.stringify(current.selection) !== JSON.stringify(parent.selection)
    )
      await this.coordinator.select(parent.selection);
    this.main.backgroundCoordinator = this.coordinator;
    await this.coordinator.recoverAcceptedInput();
    this.coordinator.recover();
  }

  async flush() {
    if (
      this.flushing ||
      !this.main.active() ||
      automationPaused(this.main.store, this.main.session())
    )
      return;
    this.flushing = true;
    try {
      const rows = this.main.store.db
        .prepare(
          "SELECT key,value FROM settings WHERE key GLOB 'chat-background-result:*' AND coalesce(json_extract(value,'$.delivered'),0)=0 LIMIT 4",
        )
        .all();
      for (const row of rows) {
        const key = String(row.key) as `chat-background-result:${string}`;
        const result = this.main.store.get(key)!;
        if (
          this.main.session()?.id !== result.parentSessionId ||
          this.main.session()?.epoch !== result.parentEpoch
        )
          continue;
        const scope = this.main.store.get(
          `chat-background-control:${String(row.key).slice("chat-background-result:".length)}`,
        );
        if (!scope || scope.workIds.some((id) => this.main.store.get(`stop:${id}`))) continue;
        const controlId = String(row.key).slice("chat-background-result:".length);
        const control = this.main.store.get(`worker-control:${controlId}`);
        const reportKey = control?.reportKey;
        const report = reportKey?.startsWith("worker-report:")
          ? this.main.store.get(reportKey as `worker-report:${string}`) : null;
        const exactRun = Boolean(report?.event) && report!.event.workId === control?.workId &&
          report!.event.environmentId === control?.environmentId &&
          report!.event.threadId === control?.threadId && report!.event.runId === control?.runId;
        // A worker's handoff and its finished run are one result. Tot's answer to the handoff is
        // the reply the user is waiting for once the run's card shows, even after the card
        // covered the handoff's own record.
        const finished = exactRun && report!.event.update?.kind === "worker-handoff"
          ? runResultReport(this.main.store, report!.event) : null;
        // A dismissed no-change report has no user-facing outcome to announce.
        if (report?.phase === "dismissed" && !(finished && report.acknowledgement?.kind === "visible-terminal-result")) {
          this.main.store.set(key, { ...result, delivered: true });
          continue;
        }
        // If the run's card is still being saved, retain the answer for the next flush.
        if (finished && finished.report.fact?.phase !== "visible") continue;
        const outcomes = backgroundOutcomes(this.main.store, scope.workIds);
        const visibleKey = (id: string) => `chat-background-visible:${JSON.stringify([scope.parentSessionId, scope.parentEpoch, id])}` as const;
        const attention = report && [report.status, report.event?.update?.kind]
          .some(value => ["blocked", "failed", "needs-input", "pending-input"].includes(value ?? ""));
        const completedReport = report?.event.update.kind === "completed" &&
          ["completed", "local-review"].includes(report.status ?? "");
        // A worker can finish without changing the task's gate (for example, pushing an
        // existing PR). Tot's answer still belongs in chat after the card, even while the
        // separate assessment record is pending. This never marks the task completed.
        const exactFinishedRun = Boolean(finished) || ((report?.event.update.kind === "completed" || report?.event.update.kind === "failed") && exactRun);
        // If the card's save is still in flight, retain the answer for the next flush.
        if (exactFinishedRun && !finished && !completedReport && report!.fact?.phase !== "visible") continue;
        const finishedRunReport = completedReport || exactFinishedRun;
        const resultVisibleKey = finishedRunReport && reportKey ? visibleKey(reportKey) : null;
        const resultAlreadyVisible = resultVisibleKey && this.main.store.get(resultVisibleKey) === reportKey;
        const deliveredOutcome = (id: string) => finishedRunReport && report!.event.workId === id
          ? `${outcomes[id]}:${reportKey}` : outcomes[id];
        const changed = scope.workIds.filter(id =>
          !(resultAlreadyVisible && !attention && report?.event.workId === id) &&
          (scope.outcomes?.[id] !== outcomes[id] || (attention && report!.event.workId === id) ||
            (finishedRunReport && report!.event.workId === id)) &&
          this.main.store.get(visibleKey(id)) !== deliveredOutcome(id));
        if (!changed.length) {
          this.main.store.set(key, { ...result, delivered: true });
          continue;
        }
        const subjects = changed.slice(0, 2).map(id => {
          const { project, title } = taskSubject(this.main.store, id);
          return [project.slice(0, 60), (title || "Task update").slice(0, 100)].filter(Boolean).join(": ");
        });
        if (changed.length > 2) subjects.push(`${changed.length - 2} more tasks`);
        // The saved narrative is Tot's answer to the user. Report headings, quoted requests and
        // handoff packaging stay in the durable record rather than becoming the visible reply.
        const summary = (report && taskReportNarrative(report)) || result.text.trim();
        const visible = summary.length > 1200 ? summary.slice(0, 1200).trimEnd() + "…" : summary;
        const text = finishedRunReport ? visible : `**Update** · ${subjects.join("; ")}\n\n${visible}`;
        const recorded = await this.main.recordFact({ ...result, text, attempt: 1 });
        if (recorded && this.main.session()?.id === scope.parentSessionId &&
          this.main.session()?.epoch === scope.parentEpoch &&
          !automationPaused(this.main.store, this.main.session()) &&
          !scope.workIds.some(id => this.main.store.get(`stop:${id}`))) this.main.store.transaction(() => {
          for (const id of changed) this.main.store.set(visibleKey(id), deliveredOutcome(id)!);
          if (resultVisibleKey && changed.includes(report!.event.workId))
            this.main.store.set(resultVisibleKey, reportKey!);
          // The handoff answer also answers its finished run, which must not wake Tot again.
          if (finished) {
            this.main.store.set(visibleKey(finished.key), finished.key);
            acknowledgeAnsweredResult(this.main.store, finished.key, visible);
          }
          // Tot's answer to a finished run is now in chat; stop re-waking it for the same result.
          if (exactFinishedRun && !completedReport && reportKey?.startsWith("worker-report:"))
            acknowledgeAnsweredResult(this.main.store, reportKey as `worker-report:${string}`, visible);
          this.main.store.set(key, { ...result, delivered: true });
        });
      }
    } finally {
      this.flushing = false;
    }
  }
}
