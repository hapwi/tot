import { controlMembers } from "./chat/control-scope.ts";
import {
  taskAcceptanceScope,
  taskHasLiveWorker,
  userTaskAcceptance,
  userTaskDismissal,
} from "./task-acceptance.ts";
import {
  taskChangeCurrent,
  taskChangeActivity,
  taskPauseBasis,
  taskChangeBasis,
} from "./task-change.ts";
import { createHash } from "node:crypto";
import { workById, coordinatorSource } from "./coordinator-source.ts";
import { taskRows, taskLifecycle } from "./task-lifecycle.ts";
import type { Store, ReadStore } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { CoordinatorBinding } from "./provider/coordinator-base.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** The accepted worker thread this task is explicitly being advanced by. It owns nothing. */
export interface ActivityActor {
  kind: "worker";
  environmentId: string;
  threadId: string;
  runId: string;
  projectId?: string;
}
const LIVE_WORKER = new Set(["starting", "running", "waiting"]);
/** The live accepted record of one worker thread, whichever task tracks it. */
function liveWorker(store: ReadStore, actor: ActivityActor) {
  for (const work of store.all("work"))
    for (const worker of store.get(`workers:${work.id}`, [])) {
      if (
        worker.threadId === actor.threadId &&
        worker.environmentId === actor.environmentId &&
        (!actor.projectId || worker.projectId === actor.projectId) &&
        LIVE_WORKER.has(worker.status) &&
        !store.get(`stop:${work.id}`) &&
        !store.get(`stopped-run:${worker.runId}`)
      )
        return worker;
    }
  return null;
}
export interface TaskActivityReceipt {
  changeScope?: string;
  actor?: ActivityActor;
  taskId: string;
  revision: number;
  state: "working" | "idle" | "done";
  sourceWorkId: string;
  runId: string;
  sourceBasis: string;
  targetBasis: string;
  evidence: string;
  reason: string;
  recordedAt: string;
}
/** The one project a task is known to belong to, from its goal, its ordered item or its workers. */
function taskProject(store: ReadStore, taskId: string): string | null {
  const ordered = store.get("ordered-work")?.items.find((item) => `ordered:${item.id}` === taskId);
  const ids = new Set<string>(ordered?.projectIds ?? []);
  if (!ordered) {
    const goal = store.get(`goal:${store.get(`work-goal:${taskId}`) ?? taskId}`);
    if (goal?.projectId) ids.add(goal.projectId);
    for (const row of taskRows(store, taskId))
      for (const worker of store.get(`workers:${row.id}`, []))
        if (worker.projectId) ids.add(worker.projectId);
  }
  return ids.size === 1 ? [...ids][0] : null;
}
/** An unbound ordered item is reopened by any change to its scope, which bumps its revision. */
const directBasis = (item: { id: string; revision: number }) => hash([item.id, item.revision]);
/**
 * Direct Tot work has no worker whose result could complete it. Its completion is Tot's recorded
 * claim, honored only for the exact scope revision it was made against and never for held scope.
 */
export function directTaskDone(store: ReadStore, taskId: string) {
  const accepted = userTaskAcceptance(store, taskId);
  if (accepted) return true;
  const item = store.get("ordered-work")?.items.find((item) => `ordered:${item.id}` === taskId);
  const receipt = store.get(`task-activity:${taskId}`);
  return Boolean(
    item &&
    !item.workId &&
    item.gate === "continue" &&
    receipt?.state === "done" &&
    receipt.targetBasis === directBasis(item),
  );
}
function target(store: ReadStore, taskId: string) {
  if (taskId.startsWith("ordered:")) {
    const item = store.get("ordered-work")?.items.find((item) => `ordered:${item.id}` === taskId);
    if (!item || item.workId) throw new Error("Select the existing canonical task.");
    return {
      basis: hash(item),
      held: item.gate !== "continue",
      resumable: item.gate === "deferred",
      finished: directTaskDone(store, taskId) || Boolean(userTaskAcceptance(store, taskId)),
    };
  }
  const work = workById(store, taskId);
  if (
    !work ||
    (store.get(`work-goal:${taskId}`) ?? taskId) !== taskId ||
    (!store.get(`task-identity:${taskId}`) && !store.get(`goal:${taskId}`))
  )
    throw new Error("Select the existing canonical task.");
  const rows = taskRows(store, taskId);
  const gates = (store.get("ordered-work")?.items ?? []).filter((item) =>
    rows.some((row) => row.id === item.workId),
  );
  return {
    basis: hash([
      rows.map((row) => [row.id, store.get(`workers:${row.id}`), store.get(`stop:${row.id}`)]),
      gates,
    ]),
    held:
      rows.some((row) => store.get(`stop:${row.id}`)) ||
      gates.some((item) => item.gate !== "continue"),
    resumable:
      !rows.some((row) => store.get(`stop:${row.id}`)) &&
      gates.some((item) => item.gate === "deferred") &&
      gates.every((item) => ["continue", "deferred"].includes(item.gate)),
    finished:
      Boolean(userTaskAcceptance(store, taskId)) ||
      ["done", "shipped", "superseded"].includes(taskLifecycle(store, taskId)?.status ?? ""),
  };
}
export function taskActivity(store: ReadStore, taskId: string) {
  const receipt = store.get(`task-activity:${taskId}`);
  if (!receipt || receipt.state !== "working") return null;
  if (receipt.changeScope)
    return taskChangeActivity(store, taskId)?.sourceWorkId === receipt.sourceWorkId
      ? receipt
      : null;
  try {
    const scope = target(store, taskId),
      source = workById(store, receipt.sourceWorkId);
    const binding = store.get(`work-source:${receipt.sourceWorkId}`);
    const input = store.get(`provider-input:${receipt.sourceWorkId}`);
    const session = binding?.sessionId ? store.get(`chat-session:${binding.sessionId}`) : null;
    // Activity by a worker lasts exactly as long as that worker is live. Tot's own turn is not needed.
    if (receipt.actor)
      return !scope.held &&
        !scope.finished &&
        scope.basis === receipt.targetBasis &&
        liveWorker(store, receipt.actor)
        ? receipt
        : null;
    if (
      scope.held ||
      scope.finished ||
      scope.basis !== receipt.targetBasis ||
      !source ||
      source.run_id !== receipt.runId ||
      !["running", "waiting"].includes(source.status) ||
      store.get(`stop:${source.id}`) ||
      store.get(`stopped-run:${receipt.runId}`) ||
      hash(binding) !== receipt.sourceBasis ||
      binding?.backend !== "tot-t3" ||
      input?.phase !== "accepted" ||
      input.runId !== receipt.runId ||
      store.get("chat-current-session") !== binding.sessionId ||
      session?.state !== "running" ||
      session.activeRunId !== receipt.runId ||
      session.nativeChildGate ||
      session.epoch !== binding.epoch ||
      session.threadId !== binding.threadId ||
      session.environmentId !== binding.environmentId
    )
      return null;
    return receipt;
  } catch {
    return null;
  }
}
export function taskRevisions(store: ReadStore, taskId: string) {
  return {
    revision: store.get(`task-activity:${taskId}`)?.revision ?? 0,
    statusRevision: store.get(`task-status:${taskId}`)?.revision ?? 0,
  };
}
export async function updateTaskActivity(
  store: Store,
  t3: T3,
  binding: CoordinatorBinding,
  input: TotToolArguments["tot_task_activity"],
) {
  const userAcceptance = ["accept", "reopen", "dismiss", "restore"].includes(input.action ?? "");
  if (userAcceptance && !input.requestId)
    input = {
      ...input,
      requestId: `accept-${hash([input, binding.coordinatorRunId]).slice(0, 40)}`,
    };
  const scope = target(store, input.taskId);
  const current = store.get(`task-activity:${input.taskId}`);
  if (!input.action || input.action === "read")
    return {
      taskId: input.taskId,
      ...taskRevisions(store, input.taskId),
      activity: taskActivity(store, input.taskId),
      title: store.get(`task-title:${input.taskId}`),
      statusOverride: store.get(`task-status:${input.taskId}`),
      userAcceptance: userTaskAcceptance(store, input.taskId),
      dismissal: userTaskDismissal(store, input.taskId),
    };
  if (input.action === "override-status" || input.action === "clear-status")
    throw new Error("Use Tot's user-authorized status override control.");
  let sourceWorkId = binding.sourceWorkId ?? binding.workId;
  // Steering can bind tools to the newest input while the model answers an earlier message
  // in the same live turn. Keep the exact genuine user source rather than requiring new words.
  const currentSource = store.get(`work-source:${sourceWorkId}`);
  if (
    userAcceptance &&
    input.evidence?.trim() &&
    store.get(`provider-input:${sourceWorkId}`)?.kind === "user" &&
    currentSource?.backend === "tot-t3" &&
    !workById(store, sourceWorkId)?.request.includes(input.evidence)
  ) {
    const sibling = store.all("work", "run_id=?", binding.coordinatorRunId).find((work) => {
      const source = store.get(`work-source:${work.id}`);
      return (
        work.request.includes(input.evidence!) &&
        store.get(`provider-input:${work.id}`)?.kind === "user" &&
        !store.get(`stop:${work.id}`) &&
        source?.backend === "tot-t3" &&
        source.sessionId === currentSource.sessionId &&
        source.epoch === currentSource.epoch &&
        source.threadId === currentSource.threadId &&
        source.environmentId === currentSource.environmentId
      );
    });
    if (sibling) sourceWorkId = sibling.id;
  }
  const source = workById(store, sourceWorkId);
  if (
    !source ||
    store.get(`work-kind:${sourceWorkId}`)?.endsWith("control") ||
    typeof input.evidence !== "string" ||
    !input.evidence.trim() ||
    input.evidence.length > 2000 ||
    !source.request.includes(input.evidence) ||
    typeof input.reason !== "string" ||
    !input.reason.trim() ||
    input.reason.length > 1000 ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(input.requestId ?? "")
  )
    throw new Error(
      "Task activity needs exact current user evidence and a bounded reason and request id.",
    );
  const fingerprint = hash([input, binding]),
    key = `task-activity-command:${input.requestId}` as const;
  const prior = store.get<{ fingerprint: string; receipt: TaskActivityReceipt }>(key);
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw new Error("This task request id has different content.");
    return prior.receipt;
  }
  if (
    typeof input.revision !== "number" ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 0
  )
    throw new Error(
      'Read tot_task_activity with action:"read" and this taskId, then pass its revision.',
    );
  const authority = coordinatorSource(store, t3, {
    ...binding,
    workId: sourceWorkId,
    sourceWorkId,
  });
  await authority.verify();
  authority.assertCurrent();
  if (
    scope.basis !== target(store, input.taskId).basis ||
    input.revision !== (store.get(`task-activity:${input.taskId}`)?.revision ?? 0)
  )
    throw new Error(
      'The task changed. Read its current revision with tot_task_activity action:"read" before retrying.',
    );
  if (input.action === "working" && (scope.held || scope.finished))
    throw new Error("Holds, stops and completed scope cannot become active.");
  if (
    input.action === "resume" &&
    (!scope.resumable ||
      scope.finished ||
      !/\b(resume|restart|continue|start|finish|work|working)\b|go ahead/i.test(input.evidence))
  )
    throw new Error(
      "Resume only this manually held task with explicit current user instructions. Stops, decisions and cancelled scope retain their own controls.",
    );
  if (userAcceptance) {
    if (store.get(`provider-input:${sourceWorkId}`)?.kind !== "user")
      throw new Error("Task acceptance and dismissal need a genuine current user message.");
    if (["accept", "dismiss"].includes(input.action) && taskHasLiveWorker(store, input.taskId))
      throw new Error(
        "This task still has an active worker. Acceptance and dismissal never stop or hide running work.",
      );
    if (input.action === "dismiss" && taskActivity(store, input.taskId))
      throw new Error("Tot is working on this task now. Set it idle before dismissing it.");
  }
  const pauseBasis = input.action === "amend" ? taskPauseBasis(store, input.taskId) : null;
  if (
    input.action === "amend" &&
    (!scope.resumable ||
      scope.finished ||
      input.taskId.startsWith("ordered:") ||
      !pauseBasis ||
      input.taskId === sourceWorkId ||
      store.get(`workers:${sourceWorkId}`, []).length > 0 ||
      (store.get(`work-goal:${sourceWorkId}`) != null &&
        store.get(`work-goal:${sourceWorkId}`) !== input.taskId) ||
      input.workerThreadId ||
      typeof input.changeScope !== "string" ||
      !input.changeScope.trim() ||
      input.changeScope.length > 1000 ||
      taskChangeActivity(store, input.taskId) ||
      store.get(`task-change:${sourceWorkId}`))
  )
    throw new Error(
      "Amend only one explicitly requested change on a manually paused task, preserving stops and decisions. Provide changeScope.",
    );
  const directItem = store
    .get("ordered-work")
    ?.items.find((item) => `ordered:${item.id}` === input.taskId);
  if (input.action === "done") {
    if (!directItem || directItem.workId || directItem.completion === "shipment" || scope.held)
      throw new Error(
        "Only unheld direct Tot work can be marked done here. Worker tasks and shipments complete through assessed outcomes and verified releases.",
      );
    if (input.workerThreadId !== undefined) throw new Error("Direct work has no worker thread.");
  }
  let actor: ActivityActor | undefined;
  if (input.workerThreadId !== undefined) {
    const environmentId = t3.connection()?.environmentId;
    const candidate = environmentId
      ? { kind: "worker" as const, environmentId, threadId: input.workerThreadId, runId: "" }
      : null;
    const worker = candidate && liveWorker(store, candidate);
    if (input.action !== "working" || !candidate || !worker)
      throw new Error("Name a live accepted worker thread to show it advancing this task.");
    // The worker must be an accepted continuation in an authorized project, and that project must
    // be the task's own. A thread that advanced without verified continuation is not accepted.
    const project = taskProject(store, input.taskId);
    if (
      !worker.projectId ||
      !store.get("discovery")?.projects.some((item) => item.id === worker.projectId) ||
      (project && project !== worker.projectId) ||
      (worker.previousRunId &&
        !(
          worker.continuations?.length ||
          worker.userContinuations?.length ||
          worker.acceptedContinuationObservedAt ||
          worker.manualSourceItemId
        ))
    )
      throw new Error("That worker is not an accepted continuation in this task's project.");
    actor = { ...candidate, runId: worker.runId ?? "", projectId: worker.projectId };
  }
  if (
    ![
      "working",
      "idle",
      "rename",
      "done",
      "resume",
      "amend",
      "accept",
      "reopen",
      "dismiss",
      "restore",
    ].includes(input.action)
  )
    throw new Error("Unknown task activity action.");
  if (
    input.action === "rename" &&
    (typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 100 ||
      /[\r\n]/.test(input.title))
  )
    throw new Error("Use a concise single-line outcome title.");
  const receipt: TaskActivityReceipt = {
    ...(input.action === "amend"
      ? { changeScope: input.changeScope!.trim() }
      : input.action === "rename" && current?.changeScope
        ? { changeScope: current.changeScope }
        : {}),
    ...(actor
      ? { actor }
      : input.action === "rename" && current?.actor
        ? { actor: current.actor }
        : {}),
    taskId: input.taskId,
    revision: (current?.revision ?? 0) + 1,
    state:
      input.action === "amend"
        ? "working"
        : ["resume", "accept", "reopen", "dismiss", "restore"].includes(input.action)
          ? "idle"
          : input.action === "rename"
            ? current?.sourceWorkId === sourceWorkId && taskActivity(store, input.taskId)
              ? "working"
              : "idle"
            : (input.action as "working" | "idle" | "done"),
    sourceWorkId,
    runId: binding.coordinatorRunId,
    sourceBasis: hash(store.get(`work-source:${sourceWorkId}`)),
    targetBasis: input.action === "done" ? directBasis(directItem!) : scope.basis,
    evidence: input.evidence,
    reason: input.reason,
    recordedAt: new Date().toISOString(),
  };
  store.transaction(() => {
    if (input.action === "accept")
      store.set(`task-user-acceptance:${input.taskId}`, {
        taskId: input.taskId,
        scopeBasis: taskAcceptanceScope(store, input.taskId),
        source: "conversation",
        sourceWorkId,
        runId: binding.coordinatorRunId,
        evidence: input.evidence!,
        reason: input.reason!,
        recordedAt: receipt.recordedAt,
      });
    if (input.action === "reopen") store.set(`task-user-acceptance:${input.taskId}`, null);
    // Dismissal only clears the Tasks bar entry. Workers, holds, stops, results and gates remain.
    if (input.action === "dismiss")
      store.set(`task-dismissal:${input.taskId}`, {
        taskId: input.taskId,
        scopeBasis: taskAcceptanceScope(store, input.taskId),
        sourceWorkId,
        runId: binding.coordinatorRunId,
        evidence: input.evidence!,
        reason: input.reason!,
        recordedAt: receipt.recordedAt,
      });
    if (input.action === "restore") store.set(`task-dismissal:${input.taskId}`, null);
    if (input.action === "amend") {
      store.set(`task-change:${sourceWorkId}`, {
        taskId: input.taskId,
        sourceWorkId,
        runId: binding.coordinatorRunId,
        sourceBasis: taskChangeBasis(store.get(`work-source:${sourceWorkId}`)),
        pauseBasis: pauseBasis!,
        scope: input.changeScope!.trim(),
        evidence: input.evidence!,
        recordedAt: receipt.recordedAt,
      });
      store.set(`work-goal:${sourceWorkId}`, input.taskId);
      if (!input.taskId.startsWith("ordered:"))
        store.set(`message-task:${sourceWorkId}`, {
          taskId: input.taskId,
          goalWorkId: input.taskId,
        });
    }
    if (
      input.action === "idle" &&
      !store.get(`workers:${sourceWorkId}`, []).length &&
      taskChangeCurrent(store, sourceWorkId, input.taskId)
    )
      store.set(`task-change:${sourceWorkId}`, null);
    if (input.action === "resume") {
      const plan = store.get("ordered-work")!;
      const workIds = new Set(taskRows(store, input.taskId).map((row) => row.id));
      for (const item of plan.items) {
        const selected = input.taskId.startsWith("ordered:")
          ? `ordered:${item.id}` === input.taskId
          : item.workId && workIds.has(item.workId);
        if (!selected || item.gate !== "deferred") continue;
        item.gate = "continue";
        item.revision++;
        item.delivery = null;
        if (item.workId)
          store.set(`task-resumption:${item.workId}`, {
            taskId: item.workId,
            sourceWorkId,
            planItemId: item.id,
            itemRevision: item.revision,
            evidence: input.evidence!,
          });
      }
      plan.version++;
      plan.updatedAt = receipt.recordedAt;
      store.set("ordered-work", plan);
      receipt.targetBasis = target(store, input.taskId).basis;
    }
    if (input.action === "rename")
      store.set(`task-title:${input.taskId}`, {
        title: input.title!.trim(),
        previous:
          store.get(`task-title:${input.taskId}`)?.title ??
          store.get(`task-identity:${input.taskId}`)?.title,
        receipt,
      });
    // Renaming finished direct work keeps its completion receipt.
    if (input.action !== "rename" || !(directItem && scope.finished))
      store.set(`task-activity:${input.taskId}`, receipt);
    store.set(key, { fingerprint, receipt });
  });
  return receipt;
}

/**
 * The live coordinator turn is a monitoring control for exactly this task: a wake or a PR change
 * that Tot is acting on now. It is activity for that task alone, never for queued goals in general.
 */
export function taskControlActivity(store: ReadStore, taskId: string): boolean {
  const sessionId = store.get("chat-current-session"),
    session = sessionId ? store.get(`chat-session:${sessionId}`) : null;
  if (session?.state !== "running" || !session.activeRunId || session.nativeChildGate) return false;
  return store.all("work", "run_id=?", session.activeRunId).some((work) => {
    const proof = store.get(`worker-control:${work.id}`);
    return (
      store.get(`work-kind:${work.id}`) === "provider-control" &&
      ["running", "waiting", "sending"].includes(work.status) &&
      !store.get(`stop:${work.id}`) &&
      controlMembers(proof).some(
        (member) =>
          (store.get(`work-goal:${member.workId}`) ?? member.workId) === taskId &&
          !store.get(`stop:${member.workId}`),
      )
    );
  });
}

/** Explicit host-owner acceptance is task bookkeeping, never a synthetic conversation message. */
export function acceptTaskFromHost(store: Store, input: TotToolArguments["tot_task_activity"]) {
  if (
    !["accept", "reopen"].includes(input.action ?? "") ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(input.requestId ?? "") ||
    !input.evidence?.trim() ||
    input.evidence.length > 2000 ||
    !input.reason?.trim() ||
    input.reason.length > 1000
  )
    throw new Error(
      "Choose one task with a stable request id, explicit user acceptance and a bounded reason.",
    );
  target(store, input.taskId);
  const key = `task-host-acceptance:${input.requestId}`;
  const fingerprint = hash(input),
    prior = store.get<{ fingerprint: string; receipt: unknown }>(key);
  if (prior) {
    if (prior.fingerprint !== fingerprint)
      throw new Error("This acceptance request id has different content.");
    return prior.receipt;
  }
  if (input.action === "accept" && taskHasLiveWorker(store, input.taskId))
    throw new Error("This task still has an active worker.");
  const receipt = {
    taskId: input.taskId,
    status: input.action === "accept" ? "accepted" : "reopened",
    recordedAt: new Date().toISOString(),
  };
  store.transaction(() => {
    store.set(
      `task-user-acceptance:${input.taskId}`,
      input.action === "accept"
        ? {
            taskId: input.taskId,
            scopeBasis: taskAcceptanceScope(store, input.taskId),
            source: "host-user",
            sourceWorkId: null,
            runId: null,
            evidence: input.evidence!,
            reason: input.reason!,
            recordedAt: receipt.recordedAt,
          }
        : null,
    );
    store.set(key, { fingerprint, receipt });
  });
  return receipt;
}
