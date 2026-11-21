import { ownerRequestId, requestProgress } from "./request-owner.ts";
import { userTaskAcceptance } from "./task-acceptance.ts";
import type { OrderedContinuationEvent } from "./shared/task-records.ts";
import { retryWake } from "./autonomous-coordination.ts";
import { createHash } from "node:crypto";
import { workById } from "./coordinator-source.ts";
import { workerEnvironment, workerEnvironmentIds, projectAuthorized } from "./connections.ts";
import { directTaskDone } from "./task-activity.ts";
import { lifecycleSnapshot, taskLifecycle, taskResumeAuthorization } from "./task-lifecycle.ts";
import type { Coordinators } from "./chat/coordinators.ts";
import type { Store, ReadStore } from "./store.ts";
import type { T3 } from "./t3.ts";
import type { WorkRow } from "./shared/records.ts";
import type { OrderedItem, OrderedPlan } from "./shared/task-records.ts";
import type { TotToolArguments } from "./shared/tool-contracts.ts";
import { errorMessage } from "./shared/json.ts";
type WakeRetry = { phase?: string; nextAttemptAt?: string; error?: string };

const key = "ordered-work";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp = () => new Date().toISOString();
const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && Boolean(value.trim()) && value.length <= max;
const stopped = (store: ReadStore, id: string) =>
  store.get(`stop:${id}`) ||
  ["interrupted", "cancelled", "rolled_back"].includes(workById(store, id)?.status ?? "") ||
  store
    .get(`workers:${id}`, [])
    .some(
      (worker) =>
        store.get(`stopped-run:${worker.runId}`) ||
        ["interrupted", "cancelled", "rolled_back"].includes(worker.status),
    );
export const orderedWork = (store: Pick<Store, "get">) => store.get(key, { version: 0, items: [] });
function selectedItem(plan: OrderedPlan, taskId: string) {
  const matches = plan.items.filter(
    (item) => item.id === taskId || `ordered:${item.id}` === taskId || item.workId === taskId,
  );
  if (!matches.length)
    throw new Error(
      "This work is not in the ordered plan. Use tot_agent_control amend for a bounded change to paused work. Do not page or replace the global plan for it.",
    );
  if (matches.length !== 1)
    throw new Error("Select one exact ordered item id from the task index.");
  return matches[0];
}
export function readOrderedWork(store: Store, offset?: number, taskId?: string) {
  const plan = orderedWork(store);
  if (taskId !== undefined) {
    if (!bounded(taskId, 160) || offset !== undefined)
      throw new Error("Read one taskId without a page offset.");
    return { version: plan.version, items: [selectedItem(plan, taskId)], nextOffset: null };
  }
  if (offset === undefined) {
    const snapshot = lifecycleSnapshot(store);
    const unfinished = plan.items.filter(
      (item) => item.gate !== "cancelled" && !assessed(snapshot, item),
    );
    return {
      version: plan.version,
      hiddenFinishedCount: plan.items.length - unfinished.length,
      historyOffset: plan.items.length > unfinished.length ? 0 : null,
      items: unfinished.map(({ id, title, gate, completion, workId, revision }) => ({
        id,
        title,
        gate,
        completion,
        workId,
        revision,
      })),
      nextOffset: null,
    };
  }
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Use a nonnegative ordered-task offset.");
  return {
    ...plan,
    items: plan.items.slice(offset, offset + 4),
    nextOffset: offset + 4 < plan.items.length ? offset + 4 : null,
  };
}

// Deferred requests are plan entries, not accepted goals or a second execution queue.
export function updateOrderedWork(
  store: Store,
  source: WorkRow,
  input: TotToolArguments["tot_followthrough"],
  executionSource: WorkRow = source,
) {
  const previous = orderedWork(store);
  if (
    store.get(`work-kind:${source.id}`)?.endsWith("control") ||
    store.get(`work-kind:${executionSource.id}`)?.endsWith("control") ||
    !bounded(input.evidence, 2000) ||
    !source.request.includes(input.evidence)
  )
    throw new Error(
      "Ordering and authorization changes need exact words from the current user request.",
    );
  const receiptKey = `ordered-update:${executionSource.id}:${input.version}` as const,
    fingerprint = hash(input),
    receipt = store.get(receiptKey);
  if (receipt) {
    if (receipt.fingerprint !== fingerprint)
      throw new Error("This ordered-plan revision has different content.");
    return receipt;
  }
  if (input.version !== previous.version)
    throw new Error("The ordered plan changed. Read it before updating.");
  let inputs = input.items;
  let selectedId: string | undefined;
  if (input.gate !== undefined) {
    if (!bounded(input.taskId, 160) || input.items !== undefined || input.offset !== undefined)
      throw new Error("Change one taskId and gate without replacing or paging the plan.");
    const selected = selectedItem(previous, input.taskId);
    selectedId = selected.id;
    inputs = previous.items.map((item) => ({
      ...item,
      gate: item.id === selected.id ? input.gate! : item.gate,
    }));
  } else if (input.taskId !== undefined) {
    throw new Error("Choose a gate when changing one task.");
  }
  if (!Array.isArray(inputs) || !inputs.length || inputs.length > 32)
    throw new Error("Retain 1–32 ordered tasks, including cancelled and deferred scope.");
  const ids = new Set();
  const environments = new Set(workerEnvironmentIds(store));
  const items: OrderedItem[] = inputs.map((item, index) => {
    if (
      typeof item.id !== "string" ||
      !/^[a-zA-Z0-9-]{1,60}$/.test(item.id ?? "") ||
      ids.has(item.id) ||
      !bounded(item.title, 160) ||
      !bounded(item.request, 4000) ||
      !bounded(item.finishCriteria, 1000) ||
      !["continue", "check", "stopped", "deferred", "cancelled"].includes(item.gate) ||
      !["outcome", "shipment"].includes(item.completion)
    )
      throw new Error(
        "Each task needs a unique id, title, request, finish criteria, continuation gate and completion requirement.",
      );
    ids.add(item.id);
    const old = previous.items.find((old) => old.id === item.id);
    if (selectedId && item.id !== selectedId) return old!;
    const workId = item.workId ?? null,
      work = workId && workById(store, workId);
    if (
      workId &&
      (!work ||
        !store.get(`workers:${workId}`, []).length ||
        !environments.has(workerEnvironment(store, workId) ?? ""))
    )
      throw new Error(
        "Bind only an existing accepted assignment in the connected worker environment.",
      );
    if (old?.workId && old.workId !== workId)
      throw new Error("Retain the task’s accepted owner and unfinished scope.");
    const gate =
      workId && stopped(store, workId) && ["continue", "check"].includes(item.gate)
        ? "stopped"
        : item.gate;
    const projectIds =
      item.projectIds ??
      old?.projectIds ??
      (workId
        ? [...new Set(store.get(`workers:${workId}`, []).map((worker) => worker.projectId))]
        : []);
    if (
      !Array.isArray(projectIds) ||
      projectIds.length > 16 ||
      !projectIds.every(
        (id): id is string => typeof id === "string" && projectAuthorized(store, id),
      )
    )
      throw new Error("Use authorized project identities for ordered scope.");
    const value = {
      ...(projectIds.length ? { projectIds } : {}),
      id: item.id,
      title: item.title.trim(),
      request: item.request.trim(),
      finishCriteria: item.finishCriteria.trim(),
      gate,
      completion: item.completion,
      workId,
    };
    const unchanged =
      old &&
      (Object.keys(value) as (keyof typeof value)[]).every(
        (field) => JSON.stringify(value[field]) === JSON.stringify(old[field]),
      ) &&
      previous.items[index]?.id === item.id &&
      inputs.slice(0, index).every((prior, position) => previous.items[position]?.id === prior.id);
    return {
      ...value,
      revision: unchanged ? old.revision : (old?.revision ?? 0) + 1,
      delivery: unchanged ? old.delivery : null,
    };
  });
  const missing = previous.items.filter((item) => !ids.has(item.id));
  if (missing.length)
    throw new Error(
      `Keep unfinished scope and retained history. Missing ids: ${missing.map((item) => item.id).join(", ")}. Read full items with offset: 0 and follow nextOffset before replacing the plan.`,
    );
  const plan: OrderedPlan = {
    version: previous.version + 1,
    items,
    source: {
      workId: executionSource.id,
      ...store.get(`work-source:${executionSource.id}`),
      evidence: input.evidence,
    },
    updatedAt: stamp(),
  };
  const result = { version: plan.version, recorded: true, fingerprint };
  store.transaction(() => {
    store.set(key, plan);
    const previousById = new Map([...previous.items].reverse().map((item) => [item.id, item]));
    for (const item of items) {
      const old = previousById.get(item.id);
      if (
        item.workId &&
        old?.gate === "deferred" &&
        item.gate === "continue" &&
        /\b(resume|restart|continue|start|finish)\b|go ahead/i.test(input.evidence!)
      )
        store.set(`task-resumption:${item.workId}`, {
          taskId: item.workId,
          sourceWorkId: executionSource.id,
          planItemId: item.id,
          itemRevision: item.revision,
          evidence: input.evidence,
        });
    }
    store.set(receiptKey, result);
  });
  return result;
}

function assessed(store: ReadStore, item: OrderedItem) {
  const taskId = item.workId
    ? (ownerRequestId(store, item.workId))
    : `ordered:${item.id}`;
  if (userTaskAcceptance(store, taskId)) return item.completion !== "shipment";
  // Direct Tot work has no worker to assess; its recorded completion holds for this exact revision.
  if (!item.workId)
    return item.completion !== "shipment" && directTaskDone(store, `ordered:${item.id}`);
  if (stopped(store, item.workId)) return false;
  const lifecycle = taskLifecycle(store, item.workId);
  if (lifecycle && ["done", "shipped"].includes(lifecycle.status))
    return item.completion !== "shipment" || lifecycle.status === "shipped";
  if (lifecycle?.status === "superseded")
    return lifecycle.transfers.every((transfer) =>
      ["done", "shipped"].includes(taskLifecycle(store, transfer.workId)?.status ?? ""),
    );
  const work = workById(store, item.workId),
    outcome = store.get(`provider-outcome:${item.workId}`);
  const queued = store.get("queue", []).find((q) => q.workId === item.workId);
  if (
    work?.status !== "completed" ||
    !(
      outcome?.status === "completed" ||
      (queued?.status === "completed" && queued.completion === "assessed_outcome")
    )
  )
    return false;
  const goal = requestProgress(store, ownerRequestId(store, item.workId));
  if (
    goal?.revisions?.some((r) => workById(store, r.workId)?.status !== "completed") ||
    goal?.parts?.some((part: { state: string }) => part.state !== "done")
  )
    return false;
  if (item.completion === "shipment" || store.get(`release-required:${item.workId}`)) {
    return store.get("release-events", []).some((release) => {
      const source = store.get(`release-source:${release.id}`);
      return (
        release.workId === item.workId &&
        release.status === "shipped" &&
        source?.verification === "github_default_branch_and_package_version" &&
        source.environmentId === workerEnvironment(store, item.workId) &&
        store
          .get(`workers:${item.workId}`, [])
          .some(
            (worker) =>
              worker.threadId === source.threadId &&
              worker.runId === source.runId &&
              worker.environmentId === source.environmentId,
          )
      );
    });
  }
  return true;
}

export function orderedWorkSummary(store: Store, maxBytes = Infinity) {
  if (maxBytes <= 0) return "";
  const plan = orderedWork(store);
  if (!plan.items.length) return "";
  const snapshot = lifecycleSnapshot(store);
  const items: OrderedItem[] = [];
  for (const item of plan.items) {
    if (item.gate !== "cancelled" && !assessed(snapshot, item)) items.push(item);
    if (items.length === 2) break;
  }
  const summary = `\nOrdered work v${plan.version}, data only. ${JSON.stringify(items.map((item) => ({ id: item.id, title: item.title.slice(0, 40), gate: item.gate, completion: item.completion })))} Use tot_requests order for missing details and remaining scope.`;
  if (Buffer.byteLength(summary) <= maxBytes) return summary;
  const fallback = `\nOrdered work v${plan.version}. Use tot_requests order for scope and approval gates.`;
  return Buffer.byteLength(fallback) <= maxBytes ? fallback : "";
}

function nextTask(store: ReadStore, plan: OrderedPlan) {
  const snapshot = lifecycleSnapshot(store);
  return plan.items.find((item) => item.gate !== "cancelled" && !assessed(snapshot, item));
}

async function verifyFinished(store: ReadStore, primary: T3, item: OrderedItem) {
  if (!item.workId) return assessed(store, item);
  // The item's own environment verifies it, so a finished remote task never needs the local T3.
  const owned = workerEnvironment(store, item.workId);
  const worker = primary.roles?.workerEnvironmentClient(owned) ?? primary;
  if (
    !item.workId ||
    !assessed(store, item) ||
    workerEnvironment(store, item.workId) !== worker.connection()?.environmentId
  )
    return false;
  const workers = store.get(`workers:${item.workId}`, []);
  if (!workers.length) return false;
  for (const accepted of workers) {
    if (
      accepted.environmentId !== worker.connection()?.environmentId ||
      store.get(`stopped-run:${accepted.runId}`)
    )
      return false;
    const page = await worker.call("t3_thread_read", {
      threadId: accepted.threadId,
      limit: 1,
      maxCharsPerItem: 1,
      runLimit: 50,
    });
    if (
      page.thread?.threadId !== accepted.threadId ||
      page.thread.projectId !== accepted.projectId ||
      page.thread.activeRunId ||
      page.thread.latestRunId !== accepted.runId ||
      page.thread.pendingRequestCount !== 0 ||
      page.recentRuns?.find((run) => run.runId === accepted.runId)?.status !== "completed"
    )
      return false;
    const [pending, queued] = await Promise.all([
      worker.call("t3_pending_request_list", { threadId: accepted.threadId }),
      worker.call("t3_queue_list", { threadId: accepted.threadId, limit: 1 }),
    ]);
    if (
      !Array.isArray(pending.requestIds) ||
      pending.requestIds.length ||
      !Array.isArray(queued.items) ||
      queued.items.length ||
      queued.nextCursor != null
    )
      return false;
    if (
      store
        .get("pending-input-records", [])
        .some(
          (record) =>
            record.environmentId === accepted.environmentId &&
            record.threadId === accepted.threadId &&
            ["pending", "unverified"].includes(record.status),
        )
    )
      return false;
  }
  return assessed(store, item);
}

export function assertOrderedContinuation(store: ReadStore, sourceWorkId: string) {
  const control = store.get(`ordered-control:${sourceWorkId}`);
  if (!control) return;
  const plan = orderedWork(store),
    item = nextTask(store, plan);
  if (
    plan.version !== control.version ||
    item?.id !== control.itemId ||
    item.revision !== control.revision ||
    item.gate !== "continue" ||
    (item.workId && (stopped(store, item.workId) || taskResumeAuthorization(store, item.workId))) ||
    userCursor(store) !== control.userCursor
  )
    throw new Error(
      "This ordered task is stopped, changed, or waiting for a user check. Do not start it.",
    );
}

export function bindOrderedContinuation(store: Store, sourceWorkId: string, workId: string) {
  const control = store.get(`ordered-control:${sourceWorkId}`);
  const plan = orderedWork(store),
    item = control
      ? plan.items.find((item) => item.id === control.itemId)
      : plan.source?.workId === sourceWorkId
        ? nextTask(store, plan)
        : null;
  if (
    !item ||
    (control && (plan.version !== control.version || item.revision !== control.revision)) ||
    (!control && (item.workId || item.gate !== "continue"))
  )
    return;
  item.workId = workId;
  store.set(key, plan);
}

function userCursor(store: ReadStore) {
  const row = store.db
    .prepare(
      "SELECT work.id FROM work LEFT JOIN settings kind ON kind.key='work-kind:' || work.id WHERE work.request!='' AND COALESCE(substr(json_extract(kind.value,'$'),-7),'')!='control' ORDER BY work.created_at DESC,work.rowid DESC LIMIT 1",
    )
    .get();
  return typeof row?.id === "string" ? row.id : undefined;
}

export function stopOrderedWork(store: Store, workId: string) {
  const plan = orderedWork(store),
    control = store.get(`ordered-control:${workId}`);
  let changed = false;
  for (const item of plan.items)
    if (
      (item.workId === workId || item.id === control?.itemId) &&
      ["continue", "check"].includes(item.gate)
    ) {
      item.gate = "stopped";
      item.revision++;
      changed = true;
    }
  if (changed) {
    plan.version++;
    store.set(key, plan);
  }
}

export class OrderedFollowThrough {
  store: Store;
  worker: T3;
  coordinator: Pick<Coordinators, "session" | "active" | "pending" | "dispatch">;
  pumping: Promise<void> | null = null;

  constructor(
    store: Store,
    worker: T3,
    coordinator: Pick<Coordinators, "session" | "active" | "pending" | "dispatch">,
  ) {
    this.store = store;
    this.worker = worker;
    this.coordinator = coordinator;
  }
  pump() {
    return (this.pumping ??= this.flush()
      .catch((error) => {
        this.store.set("ordered-work-error", { message: errorMessage(error) });
      })
      .finally(() => {
        this.pumping = null;
      }));
  }
  async flush() {
    const { store, worker, coordinator } = this,
      plan = orderedWork(store),
      session = coordinator.session();
    const source = plan.source;
    if (
      !plan.items.length ||
      !source ||
      !coordinator.active() ||
      session?.state !== "idle" ||
      coordinator
        .pending()
        .some((request) => !("blocking" in request) || request.blocking !== false) ||
      source.backend !== store.get("coordinator-backend", source.backend) ||
      source.sessionId !== session.id ||
      source.epoch !== session.epoch
    )
      return;
    const item = nextTask(store, plan);
    if (!item || ["deferred", "cancelled"].includes(item.gate)) return;
    if (item.workId && taskResumeAuthorization(store, item.workId)) return;
    const cursor = userCursor(store);
    if (
      store
        .all("work", "id=?", cursor ?? null)
        .some((work) =>
          ["queued", "sending", "running", "waiting", "recovering"].includes(work.status),
        )
    )
      return;
    if (item.delivery) {
      const input = store.get(`provider-input:${item.delivery.inputId}`);
      if (
        ["accepted", "terminal"].includes(input?.phase ?? "") &&
        item.delivery.phase !== "accepted"
      ) {
        item.delivery.phase = "accepted";
        store.set(key, plan);
      }
      const rejected =
        input?.phase === "rejected" &&
        [
          "Notifications must be server- or provider-created queued messages.",
          "empty-worker-notification",
        ].includes(input.rejection ?? "");
      if (!rejected && (input || item.delivery.phase !== "dispatching")) return;
      // No input was prepared before the crash. Reuse the same event and control.
    }
    const verifiedPlan = hash(plan);
    const prior = plan.items
      .slice(0, plan.items.indexOf(item))
      .filter((task: { gate: string }) => task.gate !== "cancelled");
    if (item.gate === "stopped" && !prior.length) return;
    for (const prerequisite of prior)
      if (!(await verifyFinished(store, worker, prerequisite))) return;
    if (item.workId && !stopped(store, item.workId)) {
      const work = workById(store, item.workId),
        workers = store.get(`workers:${item.workId}`, []);
      if (
        !["blocked", "failed"].includes(work.status) ||
        workers.some(
          (w: { status: string }) =>
            !["completed", "failed", "interrupted", "cancelled"].includes(w.status),
        )
      )
        return;
    }
    // Accepted-owner binding changes the plan without changing its version.
    const currentPlan = orderedWork(store);
    if (
      currentPlan.version !== plan.version ||
      hash(currentPlan) !== verifiedPlan ||
      userCursor(store) !== cursor ||
      coordinator.session()?.state !== "idle"
    )
      return;
    const action =
      item.gate === "continue" && !(item.workId && stopped(store, item.workId))
        ? "continue"
        : "ask";
    const token = hash([session.id, session.epoch, item.id, item.revision]);
    const id = `ordered-${token.slice(0, 48)}`;
    const prerequisite = prior.at(-1);
    const events: OrderedContinuationEvent[] = [
      {
        key: token,
        kind: "ordered-next",
        itemId: item.id,
        revision: item.revision,
        action,
        title: item.title,
        request: item.request,
        finishCriteria: item.finishCriteria,
        workId: item.workId,
        prerequisite: prerequisite
          ? {
              title: prerequisite.title,
              workId: prerequisite.workId,
              completion: prerequisite.completion,
            }
          : null,
        guidance:
          action === "ask"
            ? "Name the verified prerequisite and this next task. Ask once whether the user is ready. Keep stopped work stopped."
            : "Name the verified prerequisite and continue this already-authorized task without asking for extra approval. Preserve all action-specific gates.",
      },
    ];
    const inputId = `worker:${hash(events)}`;
    const wakeKey = `worker-wake:ordered-${token}` as const;
    const retry = store.get<WakeRetry>(wakeKey);
    if (
      retry?.phase === "retry-blocked" ||
      retry?.phase === "historical" ||
      (retry?.nextAttemptAt && Date.parse(retry.nextAttemptAt) > Date.now())
    )
      return;
    if (!store.get(`provider-input:${inputId}`))
      store.transaction(() => {
        if (!workById(store, id))
          store.put("work", {
            id,
            project_id: "__workspace__",
            coordinator_id: `${source.backend}:${session.id}`,
            request: "",
            prompt: "",
            status: "queued",
            thread_id: session.threadId ?? null,
            run_id: null,
            activity: "[]",
            created_at: stamp(),
            updated_at: stamp(),
          });
        store.set(`work-kind:${id}`, "followthrough-control");
        store.set(`work-source:${id}`, {
          backend: source.backend,
          sessionId: session.id,
          epoch: session.epoch,
          environmentId: session.environmentId,
          threadId: session.threadId,
        });
        store.set(`work-environment:${id}`, session.environmentId ?? null);
        store.set(`ordered-control:${id}`, {
          version: plan.version,
          itemId: item.id,
          revision: item.revision,
          userCursor: cursor,
        });
        item.delivery = { inputId, controlWorkId: id, phase: "dispatching" };
        store.set(key, plan);
        store.set(wakeKey, {
          ...retry,
          key: wakeKey,
          workId: id,
          event: events[0],
          inputId,
          phase: "dispatching",
        });
      });
    try {
      await coordinator.dispatch(workById(store, id), events);
      store.set(wakeKey, { ...store.get<WakeRetry>(wakeKey), phase: "accepted" });
      const current = orderedWork(store),
        task = current.items.find((task) => task.id === item.id);
      if (task?.delivery?.inputId === inputId) {
        task.delivery.phase = "accepted";
        store.set(key, current);
      }
    } catch (error) {
      const phase = store.get(`provider-input:${inputId}`) ? "uncertain" : "dispatching";
      if (phase === "dispatching") retryWake(store, wakeKey, error);
      else store.set(wakeKey, { ...store.get<WakeRetry>(wakeKey), phase });
      const current = orderedWork(store),
        task = current.items.find((task) => task.id === item.id);
      if (task?.delivery?.inputId === inputId) {
        task.delivery.phase = phase;
        task.delivery.error = errorMessage(error);
        store.set(key, current);
      }
    }
  }
}
