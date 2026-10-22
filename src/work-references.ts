import { firstBy } from "./shared/first-by.ts";
import type { T3 } from "./t3.ts";
import { workerClient, sourceClient, isTotSource } from "./connections.ts";
import { workerAssignments } from "./agents.ts";
import type { Store } from "./store.ts";
export interface WorkerReferenceInput {
  workId: string;
  sourceThreadId?: string;
  coordinatorRunId: string;
  threadId: string;
  runId: string;
  itemId: string;
  taskId?: string;
  stage?: string;
}

export async function registerWorkerReference(
  store: Store,
  primary: T3,
  input: WorkerReferenceInput,
) {
  const work = store.all("work", "id=?", input.workId)[0];
  if (
    isTotSource(store.get(`work-source:${input.workId}`)) &&
    (!input.sourceThreadId || input.sourceThreadId === work?.thread_id)
  )
    throw new Error(
      "Tot-owned sources register accepted normal workers through the validated route receipt, never a fabricated T3 tool item.",
    );
  // The request's own environment verifies its workers, primary or additional.
  const { client: t3, environmentId } = workerClient(store, primary, input.workId);
  if (!work || !environmentId)
    throw new Error("This assignment belongs to another or unverified environment.");
  if (store.get(`stop:${work.id}`) || ["cancelled", "interrupted"].includes(work.status))
    throw new Error("The user stopped this assignment. A handoff cannot resume it.");
  if (input.stage != null && input.stage !== "release") throw new Error("Unknown handoff stage.");
  if (
    ![input.itemId, input.coordinatorRunId, input.threadId, input.runId].every(
      (value) => typeof value === "string" && value.length,
    )
  )
    throw new Error("Provide the exact accepted handoff item and run identities.");
  const sourceThreadId = input.sourceThreadId ?? work.thread_id;
  if (typeof sourceThreadId !== "string" || !sourceThreadId.length)
    throw new Error("Provide the exact handoff source thread.");
  const nested = sourceThreadId !== work.thread_id;
  const owners = store.get(`workers:${work.id}`, []);
  const owner = nested
    ? owners.find(
        (worker) =>
          worker.threadId === sourceThreadId &&
          worker.runId === input.coordinatorRunId &&
          worker.environmentId === environmentId,
      )
    : null;
  if (nested && (!owner || ["interrupted", "cancelled"].includes(owner.status)))
    throw new Error("The handoff source run is not a registered owner of this request.");
  if (nested) {
    const ancestors = new Set([work.thread_id, sourceThreadId]);
    const byThread = firstBy(owners, (worker) => worker.threadId);
    let ancestor = owner;
    while (ancestor) {
      const parentId = ancestor.sourceThreadId ?? ancestor.delegatedFrom?.threadId;
      if (!parentId || ancestors.has(parentId)) break;
      ancestors.add(parentId);
      ancestor = byThread.get(parentId);
    }
    if (ancestors.has(input.threadId))
      throw new Error("A handoff cannot point back to its source or ancestor.");
  }
  const sourceT3 = nested ? t3 : sourceClient(store, t3, work);
  if (!nested && sourceT3.connection()?.environmentId !== environmentId)
    throw new Error(
      "Managed coordinator handoffs to normal workers must use the Tot project-routing receipt. Native managed tool items cannot authorize a normal worker.",
    );
  const source = await sourceT3.call("t3_thread_read", {
    threadId: sourceThreadId,
    itemId: input.itemId,
    maxCharsPerItem: 12000,
  });
  const coordinator = store.all("coordinators", "id=?", work.coordinator_id)[0];
  const expectedProject = nested ? owner?.projectId : coordinator?.project_id;
  if (
    source.thread.projectId !== expectedProject ||
    (source.thread.threadId && source.thread.threadId !== sourceThreadId) ||
    (nested &&
      !store.get(t3.discoveryKey)?.projects.some((project) => project.id === expectedProject))
  )
    throw new Error("The handoff source changed workspace.");
  let item = source.items.find((item) => item.itemId === input.itemId);
  if (
    !item ||
    item.runId !== input.coordinatorRunId ||
    item.type !== "dynamic_tool" ||
    (item.status && item.status !== "completed")
  )
    throw new Error("No server-produced handoff exists in that coordinator run.");
  let offset = item.nextTextOffset;
  while (offset != null) {
    if ((item.text?.length ?? 0) > 500000) throw new Error("Handoff receipt is too large.");
    const page = await sourceT3.call("t3_thread_read", {
      threadId: sourceThreadId,
      itemId: input.itemId,
      textOffset: offset,
      maxCharsPerItem: 12000,
    });
    const part = page.items.find((part) => part.itemId === input.itemId);
    if (
      !part ||
      part.runId !== item.runId ||
      part.type !== item.type ||
      page.thread.projectId !== expectedProject ||
      part.nextTextOffset === offset
    )
      throw new Error("Incomplete handoff receipt.");
    item = { ...item, text: (item.text ?? "") + (part.text ?? "") };
    offset = part.nextTextOffset;
  }
  const reference = workerAssignments([item]).find(
    (reference) => reference.threadId === input.threadId && reference.runId === input.runId,
  );
  if (
    !reference?.runId ||
    reference.threadId === work.thread_id ||
    reference.threadId === sourceThreadId ||
    (input.taskId != null && input.taskId !== reference.taskId)
  )
    throw new Error("The tool did not accept this exact worker run.");
  const data = await t3.call("t3_thread_read", {
    threadId: reference.threadId,
    limit: 1,
    runLimit: 50,
    maxCharsPerItem: 1,
  });
  if (data.thread.threadId && data.thread.threadId !== reference.threadId)
    throw new Error("The accepted worker identity changed.");
  if (nested) {
    if (
      reference.taskId &&
      (data.thread.parentThreadId !== sourceThreadId ||
        data.thread.relationshipToParent !== "subagent" ||
        data.thread.projectId !== expectedProject)
    )
      throw new Error("The delegated worker does not belong to this exact source owner.");
    const modes = ["approval-required", "auto-accept-edits", "auto", "full-access"];
    if (
      data.thread.runtimeMode &&
      source.thread.runtimeMode &&
      (modes.indexOf(data.thread.runtimeMode) < 0 ||
        modes.indexOf(source.thread.runtimeMode) < 0 ||
        modes.indexOf(data.thread.runtimeMode) > modes.indexOf(source.thread.runtimeMode))
    )
      throw new Error("The worker would expand the source owner’s permissions.");
    if (
      store
        .all("work")
        .some(
          (other) =>
            other.id !== work.id &&
            store
              .get(`workers:${other.id}`, [])
              .some(
                (worker) =>
                  worker.threadId === reference.threadId && worker.runId === reference.runId,
              ),
        )
    )
      throw new Error("This exact child run already belongs to another request.");
  }
  const project = store
    .get(t3.discoveryKey)
    ?.projects.find((project) => project.id === data.thread.projectId);
  if (!project || (work.project_id !== "__workspace__" && work.project_id !== project.id))
    throw new Error("The worker is outside this assignment’s authorized project scope.");
  const run =
    data.recentRuns?.find((run) => run.runId === reference.runId) ??
    (await t3.call("t3_thread_wait", {
      threadId: reference.threadId,
      runId: reference.runId,
      timeoutMs: 1,
    }));
  if (!run?.status) throw new Error("The exact worker run could not be verified.");
  const worker = {
    ...reference,
    environmentId,
    originRunId: nested ? (owner?.originRunId ?? work.run_id ?? undefined) : input.coordinatorRunId,
    sourceThreadId,
    sourceRunId: input.coordinatorRunId,
    sourceItemId: input.itemId,
    ...(nested && reference.taskId
      ? { delegatedFrom: { threadId: sourceThreadId, runId: input.coordinatorRunId } }
      : {}),
    projectId: project.id,
    projectTitle: project.title,
    title: data.thread.title,
    providerInstanceId: data.thread.providerInstanceId,
    model: run.model ?? data.thread.model,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  };
  const previousOutcome = store.get("queue", []).find((entry) => entry.workId === work.id);
  store.transaction(() => {
    if (
      store.get(`stop:${work.id}`) ||
      ["cancelled", "interrupted"].includes(store.all("work", "id=?", work.id)[0]?.status) ||
      store.get(`work-environment:${work.id}`) !== environmentId ||
      t3.connection()?.environmentId !== environmentId
    )
      throw new Error("The assignment stopped or changed environment during verification.");
    if (
      nested &&
      !store
        .get(`workers:${work.id}`, [])
        .some(
          (worker) =>
            worker.threadId === sourceThreadId &&
            worker.runId === input.coordinatorRunId &&
            worker.environmentId === environmentId &&
            worker.projectId === expectedProject &&
            !["interrupted", "cancelled"].includes(worker.status),
        )
    )
      throw new Error("The source owner changed during verification.");
    if (
      nested &&
      store
        .all("work")
        .some(
          (other) =>
            other.id !== work.id &&
            store
              .get(`workers:${other.id}`, [])
              .some(
                (worker) =>
                  worker.threadId === reference.threadId && worker.runId === reference.runId,
              ),
        )
    )
      throw new Error("This exact child run already belongs to another request.");
    if (input.stage === "release") store.set(`release-required:${work.id}`, true);
    const saved = store.get(`workers:${work.id}`, []);
    const previous = saved.find(
      (worker) => worker.threadId === reference.threadId && worker.runId === reference.runId,
    );
    if (!previous) {
      store.set(`workers:${work.id}`, [...saved, worker]);
      store.set(`waiting-workers:${work.id}:${work.run_id}`, true);
      store.put("work", {
        ...store.all("work", "id=?", work.id)[0],
        status: "waiting_for_workers",
        result: null,
        error: null,
        updated_at: new Date().toISOString(),
      });
      const queue = store.get("queue", []),
        entry = queue.find((entry) => entry.workId === work.id);
      if (entry) {
        entry.status = "running";
        entry.updatedAt = new Date().toISOString();
        entry.completion = null;
        entry.evidence = "A verified next-stage handoff is tracked.";
        entry.blockKind = null;
        store.set("queue", queue);
      }
    }
    if (!nested)
      store.set(`work-runs:${work.id}`, [
        ...new Set(
          [...store.get(`work-runs:${work.id}`, []), work.run_id, input.coordinatorRunId].filter(
            Boolean,
          ),
        ),
      ]);
    if (!store.get(`handoff:${work.id}:${input.itemId}`))
      store.set(`handoff:${work.id}:${input.itemId}`, {
        ...input,
        sourceThreadId,
        environmentId,
        previousResult: work.result,
        previousOutcome,
        recordedAt: new Date().toISOString(),
      });
  });
  return worker;
}
