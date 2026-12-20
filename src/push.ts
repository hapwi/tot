import { ownerRequestId } from "./request-owner.ts";
import { projectRoutineScope } from "./chat/project-routines.ts";
import { NativePush, type NativePushSend } from "./native-push.ts";
import type { T3 } from "./t3.ts";
import type { WorkerRecord } from "./shared/settings.ts";
type PushTarget = WorkerRecord & {
  workId: string;
  environmentId: string;
  projectId: string;
  runId: string;
};
type PushEvent = {
  id: string;
  kind: string;
  environmentId: string;
  threadId: string;
  runId?: string;
  workId?: string;
  requestKey?: string;
  title?: string;
  projectTitle?: string;
  routineRunId?: string;
  routineId?: string;
  occurredAt?: number;
};
import { createHash } from "node:crypto";
import { workerEnvironment } from "./connections.ts";
import { environmentClient, workerEnvironmentIds } from "./shipment-closeout.ts";
import { taskResumeAuthorization, taskReview } from "./task-lifecycle.ts";
import { continuationGate } from "./autonomous-coordination.ts";
import { isExplicitLink } from "./task-pull-requests.ts";
import { brief, humanText } from "./work-labels.ts";
import type { Pairing } from "./pairing.ts";
import type { PendingInputConnections } from "./pending-input.ts";
import type { Store } from "./store.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const terminal = new Set(["completed", "failed", "cancelled", "interrupted", "rolled_back"]);
const copy: Record<string, string> = {
  "routine-succeeded": "Your routine finished. Open Tot to see the run.",
  "routine-failed": "Your routine couldn’t finish. Open Tot to review the run.",
  "room-mention": "You were mentioned in a chat. Open Chats to reply.",
  reply: "Tot has a reply. Open Tot to read it.",
  completed: "Project work finished. Open Tot to review the result.",
  failed: "Project work stopped with an error. Open Tot to review it.",
  question: "Project work needs your input. Open Tot to respond.",
  "budget-wait": "Work is paused for a usage limit. Open Tot to see when it resumes.",
  "needs-human": "Work needs something from you. Open Tot to take a look.",
  "pr-ready": "A pull request is ready for your review. Open Tot to look at it.",
};
export class PushNotifications {
  store: Store;
  worker: Pick<T3, "connection" | "call" | "catalog" | "roles">;
  pendingInputs: Pick<PendingInputConnections, "view">;
  now: () => number;
  native: NativePush;
  polling: Promise<void> | null = null;
  closed = false;
  coordinatorEvents: () => PushEvent[] = () => [];
  routineEvents: (since: number) => PushEvent[] = () => [];

  constructor(
    store: Store,
    worker: Pick<T3, "connection" | "call" | "catalog" | "roles">,
    pendingInputs: Pick<PendingInputConnections, "view">,
    pairing: Pick<Pairing, "instanceId" | "devices" | "active">,
    {
      env = process.env,
      send,
      now = Date.now,
    }: { env?: NodeJS.ProcessEnv; send?: NativePushSend; now?: () => number } = {},
  ) {
    this.native = new NativePush(store, pairing, env, send, now);
    this.store = store;
    this.worker = worker;
    this.pendingInputs = pendingInputs;
    this.now = now;
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS push_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, environment_id TEXT NOT NULL, thread_id TEXT NOT NULL, observed_at INTEGER NOT NULL)",
    );
  }
  muted(kind: string) {
    return this.store.get<string[]>("push-muted-kinds", []).includes(kind);
  }
  // Actionable changes that name a task, not a worker run: a budget wait, a needed human check,
  // delivery that needs the user, or a pull request that is ready. Read from saved records only.
  taskEvents() {
    const events: PushEvent[] = [];
    const task = (key: string) => key.slice(key.indexOf(":") + 1);
    const done = (taskId: string) =>
      ["done", "shipped", "superseded"].includes(
        this.store.get<{ status?: string }>(`task-lifecycle:${taskId}`)?.status ?? "",
      );
    const base = { environmentId: "", threadId: "" };
    for (const row of this.store.db
      .prepare("SELECT key FROM settings WHERE key GLOB 'task-budget-wait:*'")
      .all()) {
      const taskId = task(String(row.key));
      const wait = taskResumeAuthorization(this.store, taskId);
      if (!wait || done(taskId)) continue;
      const at = String("at" in wait ? wait.at : (wait.resetAt ?? ""));
      const probing = "probes" in wait && wait.probes !== undefined;
      const manual = "phase" in wait && wait.phase === "held";
      const exhausted = probing && /manually/i.test(String(wait.reason ?? ""));
      if (probing && !exhausted) continue;
      events.push({
        ...base,
        id: hash(["budget", taskId, wait.runId, exhausted || manual ? "manual" : at]),
        workId: taskId,
        kind: "budget-wait",
      });
    }
    for (const row of this.store.db
      .prepare("SELECT key FROM settings WHERE key GLOB 'task-review:*'")
      .all()) {
      const taskId = task(String(row.key)),
        review = taskReview(this.store, taskId);
      if (review && !done(taskId))
        events.push({
          ...base,
          id: hash(["review", taskId, this.store.get(`task-review:${taskId}`)?.recordedAt]),
          workId: taskId,
          kind: "needs-human",
        });
    }
    for (const row of this.store.db
      .prepare(
        "SELECT key,value FROM worker_wakes WHERE key GLOB 'worker-wake:*' AND phase='retry-blocked' AND json_extract(value,'$.failure')='needs-user'",
      )
      .all()) {
      const wake = JSON.parse(String(row.value)) as { workId?: string; error?: string };
      if (wake.workId && !done(ownerRequestId(this.store, wake.workId)))
        events.push({
          ...base,
          id: hash(["blocked", row.key, wake.error]),
          kind: "needs-human",
          workId: wake.workId,
        });
    }
    // A worker's own needs-input report, only while it is current: undelivered, from a live accepted
    // run, not stopped or held, and not already a native pending question (which has its own alert).
    const questions = this.pendingInputs.view().filter((request) => request.status === "pending");
    const targets = this.targets();
    for (const row of this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.update.kind')='worker-needs-input' AND json_extract(value,'$.phase') IN ('pending','prepared')",
      )
      .all()) {
      // This row is JSON-encoded by the private store; malformed saved data must fail through the caller boundary.
      // react-doctor-disable-next-line react-doctor/no-unsafe-json-parse
      const { event } = JSON.parse(String(row.value)) as {
        event: {
          workId: string;
          environmentId: string;
          threadId: string;
          runId: string;
          update: { receiptId?: string; text?: string };
        };
      };
      const taskId = ownerRequestId(this.store, event.workId);
      const target = targets.find(
        (item) =>
          item.workId === event.workId &&
          item.environmentId === event.environmentId &&
          item.threadId === event.threadId &&
          item.runId === event.runId,
      );
      if (
        !target ||
        terminal.has(target.status) ||
        done(taskId) ||
        continuationGate(this.store, event.workId) ||
        questions.some(
          (request) =>
            request.environmentId === event.environmentId && request.threadId === event.threadId,
        )
      )
        continue;
      events.push({
        environmentId: event.environmentId,
        threadId: event.threadId,
        id: hash(["worker-needs-input", event.update.receiptId]),
        kind: "needs-human",
        workId: event.workId,
        title: target.title,
      });
    }
    for (const card of this.store.get("pull-request-cards", [])) {
      const checks = card.checks;
      if (
        card.state !== "open" ||
        card.isDraft ||
        !checks?.total ||
        checks.failed ||
        checks.pending ||
        checks.passed !== checks.total ||
        card.review === "CHANGES_REQUESTED" ||
        card.mergeState === "DIRTY"
      )
        continue;
      const links = [
        { workId: card.workId, threadId: card.linkedThreadId },
        ...(card.associations ?? []),
      ];
      // A pull request on Tot Chat's shared thread belongs to a task only by explicit link.
      const owned = links.find(
        (link) =>
          link.workId &&
          !done(ownerRequestId(this.store, link.workId)) &&
          (this.store
            .get(`workers:${link.workId}`, [])
            .some((worker) => worker.threadId === link.threadId) ||
            isExplicitLink(this.store, card.id, link.workId)),
      );
      if (owned)
        events.push({
          ...base,
          id: hash(["pr-ready", card.id, checks.total, card.review ?? null]),
          kind: "pr-ready",
          workId: owned.workId ?? undefined,
          title: card.title ?? undefined,
        });
    }
    return events;
  }
  /** Live worker runs on every connected computer, each identified by the environment that owns it. */
  targets() {
    const targets = new Map<string, PushTarget>();
    // Notification ownership only needs accepted workers, never prompts, transcripts or
    // the thousands of provider/control rows that share the work table.
    const owners = this.store
      .statement(`SELECT work.id, work.status, settings.value AS workers
      FROM settings JOIN work ON work.id = substr(settings.key, 9)
      WHERE settings.key GLOB 'workers:*'
      ORDER BY work.created_at ASC`)
      .all();
    for (const environmentId of workerEnvironmentIds(this.worker)) {
      const catalog = environmentClient(this.worker, environmentId)?.catalog();
      const projects = new Set(
        catalog && catalog.environmentId === environmentId
          ? catalog.projects.map((project) => project.id)
          : [],
      );
      for (const work of owners) {
        if (
          workerEnvironment(this.store, String(work.id)) !== environmentId ||
          this.store.get(`stop:${work.id}`) ||
          ["cancelled", "interrupted", "rolled_back"].includes(String(work.status))
        )
          continue;
        for (const worker of JSON.parse(String(work.workers)) as WorkerRecord[]) {
          if (
            worker.environmentId !== environmentId ||
            !worker.threadId ||
            !worker.runId ||
            !worker.projectId ||
            !projects.has(worker.projectId) ||
            this.store.get(`stopped-run:${worker.runId}`)
          )
            continue;
          targets.set(hash([environmentId, worker.threadId, worker.runId]), {
            ...worker,
            environmentId,
            projectId: worker.projectId,
            runId: worker.runId,
            workId: String(work.id),
          });
        }
      }
    }
    return [...targets.values()];
  }
  poll() {
    return (this.polling ??= this.observe().finally(() => {
      this.polling = null;
    }));
  }
  async observe() {
    if (this.closed) return;
    await this.native.drain();
    if (!this.native.configuration || this.closed) return;
    const subscriptions = this.native.subscriptions();
    if (!subscriptions.length) return;
    const targets = this.targets(),
      floor = Math.min(...subscriptions.map((row) => row.created_at));
    const observations = targets
      .map((target) => {
        const key =
          `push-run:${hash([target.environmentId, target.threadId, target.runId])}` as const;
        return { target, key, previous: this.store.get(key) };
      })
      .sort((a, b) => (a.previous?.checkedAt ?? 0) - (b.previous?.checkedAt ?? 0));
    let checked = 0;
    for (const { target, key, previous } of observations) {
      if (this.closed) return;
      if (previous?.done) continue;
      if (
        !previous &&
        terminal.has(target.status) &&
        !(Date.parse(target.completedAt ?? "") >= floor)
      ) {
        this.store.set(key, { status: target.status, done: true });
        continue;
      }
      if (this.now() - (previous?.checkedAt ?? 0) < 15000) continue;
      if (++checked > 16) break;
      this.store.set(key, { ...previous, status: target.status, checkedAt: this.now() });
      try {
        const client = environmentClient(this.worker, target.environmentId);
        if (!client) continue;
        // eslint-disable-next-line react-doctor/async-await-in-loop -- activity checks are capped at sixteen reads and each check is recorded before the next
        const page = await client.call("t3_thread_read", {
          threadId: target.threadId,
          view: "activity",
          limit: 1,
          maxCharsPerItem: 1,
          runLimit: 50,
        });
        if (
          !this.targets().some(
            (current) =>
              current.environmentId === target.environmentId &&
              current.threadId === target.threadId &&
              current.runId === target.runId,
          ) ||
          page.thread?.threadId !== target.threadId ||
          page.thread?.projectId !== target.projectId
        )
          continue;
        const run = page.recentRuns?.find((run) => run.runId === target.runId);
        if (!run) continue;
        if (!terminal.has(run.status)) {
          this.store.set(key, { status: run.status, verified: true, checkedAt: this.now() });
          continue;
        }
        if (
          Date.parse(run.completedAt ?? "") < floor ||
          (!run.completedAt && !previous?.verified)
        ) {
          this.store.set(key, { status: run.status, done: true });
          continue;
        }
        if (run.status === "completed" && page.thread.pendingRequestCount) continue;
        if (copy[run.status])
          await this.event({
            id: hash([target.environmentId, target.threadId, target.runId, "terminal"]),
            kind: run.status,
            ...target,
          });
        this.store.set(key, { status: run.status, done: true });
      } catch {
        /* No terminal evidence means no notification. Retry observation later. */
      }
    }
    const directResults: PushEvent[] = [];
    for (const work of this.store.all(
      "work",
      "status=? AND updated_at>=? ORDER BY updated_at DESC LIMIT 100",
      "completed",
      new Date(floor).toISOString(),
    )) {
      const source = this.store.get(`work-source:${work.id}`);
      const input = this.store.get(`provider-input:${source?.inputId ?? work.id}`);
      if (
        !source ||
        !work.result?.trim() ||
        source?.lane === "background" ||
        !input?.nativeClient ||
        !source.threadId ||
        !source.environmentId
      )
        continue;
      directResults.push({
        id: hash(["reply", work.id, work.run_id]),
        kind: "reply",
        environmentId: source.environmentId,
        threadId: source.threadId,
        workId: work.id,
      });
    }
    for (const event of [
      ...this.taskEvents(),
      ...this.coordinatorEvents(),
      ...directResults,
      ...this.routineEvents(Math.max(floor, this.now() - 3600000)),
    ]) {
      const seen = `push-task-seen:${event.id}` as const;
      if (this.store.get(seen) || this.closed) continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each task event claims its delivery rows before the next
      await this.event(event);
      this.store.set(seen, true);
    }
    for (const request of this.pendingInputs.view()) {
      const target = targets.find(
        (target) =>
          target.environmentId === request.environmentId && target.threadId === request.threadId,
      );
      if (request.status !== "pending" || !target || !(Date.parse(request.firstSeenAt) >= floor))
        continue;
      // eslint-disable-next-line react-doctor/async-await-in-loop -- each question event claims its durable delivery row before the next
      await this.event({
        ...target,
        id: hash([request.environmentId, request.threadId, request.requestId, "question"]),
        kind: "question",
        requestKey: request.key,
      });
    }
  }
  async event(event: PushEvent) {
    if (
      !this.native.configuration ||
      this.closed ||
      !copy[event.kind] ||
      this.muted(event.kind)
    )
      return;
    const workerEvent = event.runId !== undefined;
    if (
      workerEvent &&
      !this.targets().some(
        (target) =>
          target.environmentId === event.environmentId &&
          target.threadId === event.threadId &&
          target.runId === event.runId,
      )
    )
      return;
    const at = event.occurredAt ?? this.now();
    this.store.db
      .prepare("INSERT OR IGNORE INTO push_events VALUES (?,?,?,?,?)")
      .run(event.id, event.kind, event.environmentId, event.threadId, at);
    const taskId = event.workId && (ownerRequestId(this.store, event.workId));
    const name = event.routineRunId
      ? event.title
      : (taskId &&
          (this.store.get(`task-title:${taskId}`)?.title ||
            this.store.get(`task-name:${taskId}`)?.title)) ||
        event.title ||
        event.projectTitle;
    const title = name ? brief(humanText(name), 90) : "Tot";
    const body =
      event.kind === "completed" && name
        ? event.projectTitle && name !== event.projectTitle
          ? `Work finished in ${brief(humanText(event.projectTitle), 70)}. Open Tot to review it.`
          : "Work finished. Open Tot to review it."
        : copy[event.kind];
    // Project routines report one terminal alert when the occurrence itself settles.
    const routineWorker =
      event.workId &&
      (event.kind === "completed" || event.kind === "failed") &&
      projectRoutineScope(this.store, event.workId);
    if (!routineWorker) await this.native.event(event, body, title);
  }
  close() {
    this.closed = true;
  }
}
