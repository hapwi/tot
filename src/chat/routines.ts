import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { InputReceipt } from "../shared/settings.ts";
import type { RoutineRun, RoutineRunner, RoutineProjectTarget } from "../routines.ts";
import { automationPaused } from "./automation-pause.ts";
import { projectRoutineInspection } from "./project-routines.ts";
import { routineConfiguredPrompt } from "./routine-trigger-facts.ts";
import { continuationGate } from "../autonomous-coordination.ts";

const eventFor = (run: RoutineRun) => ({
  kind: "tot-routine",
  routineId: run.routineId,
  runId: run.id,
  title: run.title,
  prompt: run.prompt,
  timeZone: run.timeZone,
  scheduledFor: run.scheduledFor,
  ...(run.event ? { event: run.event } : {}),
  ...(run.coalescedEvents ? { coalescedEvents: run.coalescedEvents } : {}),
  ...(run.projectId && !run.event?.taskId
    ? { projectId: run.projectId, projectTarget: run.projectTarget }
    : {}),
});
const inputId = (run: RoutineRun) =>
  `worker:${createHash("sha256")
    .update(JSON.stringify([eventFor(run)]))
    .digest("hex")}`;

/** Uses Tot Chat's existing durable command journal. Never calls the regular T3 scheduler. */
export class RoutineChatRunner implements RoutineRunner {
  readonly chat: T3ChatCoordinator;
  private nextReconciliation = 0;
  readonly resolveProject?: (id: string) => Promise<RoutineProjectTarget>;
  constructor(
    chat: T3ChatCoordinator,
    resolveProject?: (id: string) => Promise<RoutineProjectTarget>,
  ) {
    this.chat = chat;
    this.resolveProject = resolveProject;
  }
  ready() {
    const session = this.chat.session();
    return Boolean(
      !this.chat.closed &&
      this.chat.active() &&
      this.chat.synchronized &&
      session?.state === "idle" &&
      !automationPaused(this.chat.store, session) &&
      !session.activeInputId &&
      !session.nativeChildGate &&
      !this.chat.blockingPending().length,
    );
  }
  inspect(run: RoutineRun): Pick<RoutineRun, "status" | "error" | "outcome"> {
    const project = run.event?.taskId ? null : projectRoutineInspection(this.chat, run);
    if (project) return project;
    const work = this.chat.work(run.id);
    const receipt = this.chat.store.get<InputReceipt>(`provider-input:${inputId(run)}`);
    // Read the native result turn even when the old host left its work row waiting.
    // A completed probe alone does not finish a routine with a pending follow-up.
    if (receipt?.workId === run.id && receipt.runId && receipt.sessionId &&
        (work?.status === "waiting" || work?.status === "completed" || work?.status === "running")) {
      const parent = this.chat.store.get(`chat-run:${receipt.sessionId}:${receipt.runId}`);
      if (parent && parent.userMessageId === receipt.messageId && parent.status === "completed" &&
          parent.delegatedCompletion?.disposition === "open") {
        let current = parent;
        const seen = new Set<string>();
        while (current.delegatedCompletion?.disposition === "open") {
          const delegation = current.delegatedCompletion;
          if (current.status !== "completed" || seen.has(current.id) || delegation.nextGeneration < 2)
            return { status: "running", error: null };
          seen.add(current.id);
          const row = this.chat.store.statement(
            `SELECT r.value FROM settings r JOIN settings c
               ON c.key='chat-native-completion:' || json_extract(r.value,'$.userMessageId')
             WHERE r.key GLOB ? AND json_extract(c.value,'$.sourceWorkId')=?
               AND json_extract(c.value,'$.parentRunId')=? AND json_extract(c.value,'$.generation')=?
             LIMIT 2`,
          ).all(`chat-run:${receipt.sessionId}:*`, run.id, current.id, delegation.nextGeneration - 1);
          if (row.length !== 1) return { status: "running", error: null };
          current = JSON.parse(String(row[0].value)) as typeof parent;
        }
        if (current.status === "completed") return { status: "succeeded", error: null };
        if (["failed", "cancelled", "interrupted", "rolled_back"].includes(current.status))
          return { status: "failed", error: `Routine result turn ended as ${current.status}.` };
        return { status: "running", error: null };
      }
    }
    if (
      work &&
      ["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(work.status)
    )
      return { status: work.status === "completed" ? "succeeded" : "failed", error: work.error };
    if (!receipt) return { status: "pending", error: null };
    if (receipt.phase === "rejected")
      return { status: "failed", error: work?.error ?? "Routine dispatch was rejected." };
    if (receipt.phase === "uncertain" || (receipt.phase === "dispatching" && !receipt.runId))
      return {
        status: "unconfirmed",
        error: "Acceptance is being reconciled; this occurrence will not be sent again.",
      };
    return { status: "running", error: null };
  }
  async reconcileUnconfirmed(run: RoutineRun) {
    const session = this.chat.session();
    const receipt = this.chat.store.get<InputReceipt>(`provider-input:${inputId(run)}`);
    // Wait for an idle host and verify the original send against the authoritative thread.
    if (!session || !this.chat.active() || !this.chat.synchronized || session.activeRunId ||
        receipt?.sessionId !== session.id || receipt.phase !== "uncertain" || receipt.runId ||
        Date.now() < this.nextReconciliation) return;
    this.nextReconciliation = Date.now() + 60_000;
    await this.chat.reconcile(session.id);
  }

  async start(run: RoutineRun, mayDispatch: () => boolean) {
    if (!this.ready() || this.inspect(run).status !== "pending") return;
    if (run.event?.taskId && continuationGate(this.chat.store, run.event.taskId)) return;
    if (run.projectId) {
      try {
        if (!this.resolveProject || !run.projectTarget || run.actAs)
          throw new Error("This project occurrence has no valid explicit project owner.");
        const current = await this.resolveProject(run.projectId);
        if (
          !mayDispatch() ||
          !this.ready() ||
          this.inspect(run).status !== "pending" ||
          (run.event?.taskId && continuationGate(this.chat.store, run.event.taskId))
        ) return;
        if (
          current.projectId !== run.projectId ||
          current.environmentId !== run.projectTarget.environmentId ||
          current.workspaceRoot !== run.projectTarget.workspaceRoot
        )
          throw new Error(
            "The scheduled project environment or folder changed; choose the project again before scheduling new work.",
          );
        this.chat.store.set(`project-routine-error:${run.id}`, null);
      } catch (error) {
        if (!mayDispatch()) return;
        this.chat.store.set(
          `project-routine-error:${run.id}`,
          error instanceof Error ? error.message : "The scheduled project is unavailable.",
        );
        return;
      }
    }
    const session = this.chat.requireSession();
    const existing = this.chat.work(run.id);
    const request = routineConfiguredPrompt(run);
    const queued = existing?.status === "queued" && existing.request === run.prompt
      ? { ...existing, request }
      : existing;
    const now = new Date().toISOString();
    this.chat.store.transaction(() => {
      this.chat.store.put(
        "work",
        queued ?? {
          id: run.id,
          project_id: "__workspace__",
          coordinator_id: `tot-t3:${session.id}`,
          request,
          prompt: "",
          status: "queued",
          thread_id: session.threadId,
          run_id: null,
          message_id: null,
          credential_id: null,
          result: null,
          error: null,
          activity: "[]",
          created_at: now,
          updated_at: now,
        },
      );
      this.chat.store.set(`work-kind:${run.id}`, "routine-control");
      this.chat.store.set(`routine-browser:${run.id}`, {
        sourceWorkId: run.sourceWorkId,
        browserClientId: run.browserClientId,
      });
      this.chat.store.set(`work-source:${run.id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        assignmentWorkId: null,
        environmentId: session.environmentId,
        threadId: session.threadId,
      });
      this.chat.store.set(`work-environment:${run.id}`, session.environmentId);
      if (run.projectId && run.projectTarget)
        this.chat.store.set(`project-routine:${run.id}`, {
          occurrenceId: run.id,
          routineId: run.routineId,
          target: run.projectTarget,
        });
    });
    await this.chat.dispatch(this.chat.work(run.id)!, [eventFor(run)]);
  }
}
