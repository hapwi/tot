import { isRecord, errorMessage } from "./shared/json.ts";
import { assertTaskEvidence } from "./task-evidence.ts";
import type { Engine } from "./engine.ts";
import type { QueueItem } from "./shared/settings.ts";
import type { Store } from "./store.ts";

const stamp = () => new Date().toISOString();
const done = new Set(["completed", "cancelled"]);
const validId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9-]{16,60}$/.test(value);

export function validateScope(store: Store, projectId: unknown): asserts projectId is string {
  if (
    typeof projectId !== "string" ||
    (projectId !== "__workspace__" &&
      !store.get("discovery")?.projects.some((p) => p.id === projectId))
  )
    throw new Error("Choose an authorized project.");
}

export function scopedAssessment(text: string, workId: string | undefined) {
  const values = [...text.matchAll(/<tot-outcome\b([^>]*)>([\s\S]*?)<\/tot-outcome>/g)].filter(
    ([, attrs]) => /\bwork-id="([^"]+)"/.exec(attrs)?.[1] === workId,
  );
  if (values.length !== 1) return null;
  const status = /\bstatus="(completed|blocked|failed)"/.exec(values[0][1])?.[1];
  return status ? { status, evidence: values[0][2].trim() } : null;
}

export function finishQueuedWork(
  store: Store,
  workId: string | undefined,
  runStatus: string,
  text: string,
) {
  const queue = store.get("queue", []);
  const item = queue.find((item) => item.workId === workId);
  if (!item || done.has(item.status)) return text;
  const shared = store.get(`assessment-scope:${workId}`, []).length > 1;
  const assessments = [...text.matchAll(/<tot-outcome\b([^>]*)>([\s\S]*?)<\/tot-outcome>/g)].map(
    ([, attributes, evidence]) => ({
      workId: /\bwork-id="([^"]+)"/.exec(attributes)?.[1],
      status: /\bstatus="(completed|blocked|failed)"/.exec(attributes)?.[1],
      evidence,
    }),
  );
  const selected = assessments.filter(
    (value) => value.workId === workId || (!value.workId && !shared),
  );
  const assessment = selected.length === 1 && selected[0].status ? selected[0] : null;
  const responseOnly =
    item.kind === "request" && !shared && !store.get(`workers:${workId}`, []).length;
  let status =
    runStatus === "completed"
      ? (assessment?.status ?? (responseOnly ? "completed" : "blocked"))
      : runStatus === "failed"
        ? "failed"
        : "blocked";
  const missingRelease =
    status === "completed" &&
    store.get(`release-required:${workId}`) &&
    !store.get("release-events", []).some((release) => release.workId === workId);
  if (missingRelease) status = "blocked";
  let evidenceBlock: string | undefined;
  if (status === "completed" && store.get(`workers:${workId}`, []).length) {
    try {
      assertTaskEvidence(store, workId!);
    } catch (error) {
      status = "blocked";
      evidenceBlock = errorMessage(error);
    }
  }
  item.status = status;
  item.completion = assessment
    ? "assessed_outcome"
    : responseOnly
      ? "coordinator_response"
      : "unassessed_outcome";
  item.evidence =
    evidenceBlock ??
    (missingRelease
      ? "The shipment remains unfinished until its release receipt is verified and delivered."
      : assessment?.evidence?.trim().slice(0, 6000) ||
        (runStatus === "completed"
          ? "The run ended without a completion assessment. The outcome remains unfinished."
          : `The T3 run ${runStatus}.`));
  item.blockKind = status === "blocked" ? "outcome" : null;
  item.updatedAt = stamp();
  store.set("queue", queue);
  return text.replace(/<tot-outcome\b[^>]*>[\s\S]*?<\/tot-outcome>/g, "").trim();
}

export class WorkQueue {
  store;
  engine;
  notify;
  busy;

  constructor(store: Store, engine: Engine, notify = () => {}) {
    this.store = store;
    this.engine = engine;
    this.notify = notify;
    this.busy = false;
  }
  list() {
    return this.store.get("queue", []);
  }
  change(input: unknown) {
    if (!isRecord(input)) throw new Error("Choose add, reorder, cancel or resume.");
    let queue = this.list();
    if (input.action === "add") {
      if (
        !Array.isArray(input.items) ||
        !input.items.length ||
        input.items.length > 30 ||
        queue.length + input.items.length > 300
      )
        throw new Error("Add up to 30 outcomes at a time.");
      const added: QueueItem[] = input.items.map((item: unknown) => {
        if (!isRecord(item))
          throw new Error(
            "Each outcome needs a stable ID, project, title, request and finish criteria.",
          );
        validateScope(this.store, item.projectId);
        if (
          !validId(item.id) ||
          typeof item.title !== "string" ||
          !item.title.trim() ||
          item.title.length > 160 ||
          typeof item.request !== "string" ||
          !item.request.trim() ||
          item.request.length > 30000 ||
          typeof item.finishCriteria !== "string" ||
          !item.finishCriteria.trim() ||
          item.finishCriteria.length > 4000
        )
          throw new Error(
            "Each outcome needs a stable ID, project, title, request and finish criteria.",
          );
        const dependsOn = item.dependsOn ?? [];
        if (!Array.isArray(dependsOn) || !dependsOn.every(validId))
          throw new Error("Use real queue IDs for dependencies.");
        const value = {
          id: item.id,
          projectId: item.projectId,
          title: item.title.trim(),
          request: item.request.trim(),
          finishCriteria: item.finishCriteria.trim(),
          dependsOn: [...new Set(dependsOn)],
        };
        const previous = queue.find((q) => q.id === item.id);
        if (previous) {
          if (
            (Object.keys(value) as (keyof typeof value)[]).some(
              (key) => JSON.stringify(previous[key]) !== JSON.stringify(value[key]),
            )
          )
            throw new Error("This outcome ID already belongs to different work.");
          return previous;
        }
        return {
          ...value,
          status: "queued",
          attempt: 1,
          workId: `queue-${item.id}-1`,
          createdAt: stamp(),
          updatedAt: stamp(),
        };
      });
      const map = new Map([...queue, ...added].map((item) => [item.id, item]));
      const checked = new Set();
      function visit(id: string, path = new Set<string>()) {
        if (path.has(id)) throw new Error("Queue dependencies cannot form a cycle.");
        if (checked.has(id)) return;
        const item = map.get(id);
        if (!item) throw new Error("A dependency is missing from the queue.");
        for (const dep of item.dependsOn) visit(dep, new Set([...path, id]));
        checked.add(id);
      }
      for (const item of added) visit(item.id);
      queue = [...map.values()];
    } else if (input.action === "reorder") {
      if (
        !Array.isArray(input.ids) ||
        input.ids.length !== queue.length ||
        new Set(input.ids).size !== queue.length ||
        input.ids.some((id: unknown) => !queue.some((q) => q.id === id))
      )
        throw new Error("Reorder the existing outcomes without dropping any.");
      queue = input.ids.map((id: unknown) => queue.find((q) => q.id === id)!);
    } else {
      const item = queue.find((q) => q.id === input.id);
      if (!item) throw new Error("Unknown queued outcome.");
      if (input.action === "cancel") {
        if (item.status === "running")
          throw new Error("Stop the active work before cancelling its outcome.");
        item.status = "cancelled";
      } else if (input.action === "resume") {
        if (!["blocked", "failed"].includes(item.status))
          throw new Error("Only blocked or failed outcomes can be resumed.");
        item.attempt++;
        item.workId = `queue-${item.id}-${item.attempt}`;
        item.status = "queued";
        item.error = null;
        item.blockKind = null;
      } else throw new Error("Choose add, reorder, cancel or resume.");
      item.updatedAt = stamp();
    }
    if (
      queue.some((item, index: number) =>
        item.dependsOn.some(
          (id) =>
            queue.findIndex((q) => q.id === id) >= index &&
            queue.find((q) => q.id === id)?.status !== "completed",
        ),
      )
    )
      throw new Error("Put dependencies before the outcomes that need them.");
    this.store.set("queue", queue);
    this.notify();
    return queue;
  }
  async pump() {
    if (this.busy || this.engine.stopped) return;
    this.busy = true;
    try {
      const queue = this.list();
      const item = queue.find((item: { status: string }) => !done.has(item.status));
      if (!item) return;
      if (
        item.blockKind === "dependency" &&
        item.dependsOn.every((id) => queue.find((q) => q.id === id)?.status === "completed")
      ) {
        item.status = "queued";
        item.blockKind = null;
      }
      if (!["queued", "running"].includes(item.status)) return;
      const missing = item.dependsOn.filter(
        (id) => queue.find((q) => q.id === id)?.status !== "completed",
      );
      if (missing.length) {
        item.status = "blocked";
        item.blockKind = "dependency";
        item.evidence = `Waiting for ${missing.join(", ")}.`;
        this.store.set("queue", queue);
        this.notify();
        return;
      }
      validateScope(this.store, item.projectId);
      const work = this.engine.work(item.workId);
      if (work) {
        if (work.result) {
          finishQueuedWork(this.store, work.id, work.status, work.result);
          this.notify();
        } else this.engine.recover();
        return;
      }
      if (
        this.store
          .all("work")
          .some(
            (w: { status: string }) =>
              !["completed", "failed", "cancelled", "interrupted", "rolled_back"].includes(
                w.status,
              ),
          )
      )
        return;
      item.status = "running";
      item.updatedAt = stamp();
      this.store.set("queue", queue);
      this.store.set(`work-intent:${item.workId}`, {
        kind: "queued-outcome",
        queueId: item.id,
        projectId: item.projectId,
        finishCriteria: item.finishCriteria,
      });
      try {
        await this.engine.submit(item.request, item.workId);
      } catch (error) {
        item.status = "queued";
        item.error = errorMessage(error);
        this.store.set("queue", queue);
      }
      this.notify();
    } finally {
      this.busy = false;
    }
  }
}
