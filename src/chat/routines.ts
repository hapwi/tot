import { createHash } from "node:crypto";
import type { T3ChatCoordinator } from "./coordinator.ts";
import type { InputReceipt } from "../shared/settings.ts";
import type { RoutineRun, RoutineRunner } from "../routines.ts";
import { automationPaused } from "./automation-pause.ts";

const eventFor = (run: RoutineRun) => ({
  kind: "tot-routine",
  routineId: run.routineId,
  runId: run.id,
  title: run.title,
  prompt: run.prompt,
  timeZone: run.timeZone,
  scheduledFor: run.scheduledFor,
});
const inputId = (run: RoutineRun) =>
  `worker:${createHash("sha256")
    .update(JSON.stringify([eventFor(run)]))
    .digest("hex")}`;

/** Uses Tot Chat's existing durable command journal. Never calls the regular T3 scheduler. */
export class RoutineChatRunner implements RoutineRunner {
  readonly chat: T3ChatCoordinator;
  constructor(chat: T3ChatCoordinator) {
    this.chat = chat;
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
  inspect(run: RoutineRun): Pick<RoutineRun, "status" | "error"> {
    const work = this.chat.work(run.id);
    const receipt = this.chat.store.get<InputReceipt>(`provider-input:${inputId(run)}`);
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
  async start(run: RoutineRun) {
    if (!this.ready() || this.inspect(run).status !== "pending") return;
    const session = this.chat.requireSession();
    const existing = this.chat.work(run.id);
    const now = new Date().toISOString();
    this.chat.store.transaction(() => {
      this.chat.store.put(
        "work",
        existing ?? {
          id: run.id,
          project_id: "__workspace__",
          coordinator_id: `tot-t3:${session.id}`,
          request: run.prompt,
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
      this.chat.store.set(`work-source:${run.id}`, {
        backend: "tot-t3",
        sessionId: session.id,
        epoch: session.epoch,
        assignmentWorkId: null,
        environmentId: session.environmentId,
        threadId: session.threadId,
      });
      this.chat.store.set(`work-environment:${run.id}`, session.environmentId);
    });
    await this.chat.dispatch(this.chat.work(run.id)!, [eventFor(run)]);
  }
}
