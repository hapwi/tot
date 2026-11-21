import { createHash } from "node:crypto";
import { T3ChatClient } from "./chat/t3-client.ts";
import type { Store } from "./store.ts";
import type { WorkRow } from "./shared/records.ts";
import type { WorkerRecord } from "./shared/settings.ts";

export interface TaskCloseoutReceipt {
  status: "closed-out";
  workId: string;
  recordedAt: string;
  removedWorkIds: string[];
  deletedThreadIds: string[];
  preservedConversationWorkId?: string;
  restrictions: string[];
}

/** Forget selected task records; a native deletion is not a claim of successful delivery. */
export async function closeTask(
  store: Store,
  id: string,
  rows: WorkRow[],
  requestId: string,
  record: (receipt: TaskCloseoutReceipt) => void,
  conversationWorkId?: string,
) {
  const ids = new Set(rows.map((row) => row.id));
  if (!ids.size) throw new Error("Choose an existing task.");
  if (
    rows.some(
      (row) =>
        row.id !== conversationWorkId &&
        ["saved", "sending", "preparing", "queued", "starting", "running", "waiting"].includes(
          row.status,
        ),
    )
  )
    throw new Error("Finish the task’s active conversation work before close-out.");
  const workers = [
    ...new Map(
      rows
        .flatMap((row) => [
          ...store.get(`workers:${row.id}`, []),
          ...store.get(`accepted-runs:${row.id}`, []),
        ])
        .map((worker) => [JSON.stringify([worker.environmentId, worker.threadId]), worker]),
    ).values(),
  ];
  const runtime = store.get("chat-t3-runtime");
  if (workers.some((worker) => !runtime || worker.environmentId !== runtime.environmentId))
    throw new Error(
      "Close-out currently supports Tot-owned threads only; external task history is retained.",
    );
  const protectedThreads = new Set(store.all("coordinators").map((row) => row.thread_id));
  for (const key of ["chat-current-session", "chat-background-session"] as const) {
    const sessionId = store.get(key),
      session = sessionId && store.get(`chat-session:${sessionId}`);
    if (session) protectedThreads.add(session.threadId);
  }
  const threads = new Set(workers.map((worker) => worker.threadId));
  if (
    workers.some((worker) => protectedThreads.has(worker.threadId)) ||
    store
      .all("work")
      .some(
        (row) =>
          !ids.has(row.id) &&
          [...store.get(`workers:${row.id}`, []), ...store.get(`accepted-runs:${row.id}`, [])].some(
            (worker) => threads.has(worker.threadId),
          ),
      )
  )
    throw new Error("Shared conversation or worker history cannot be deleted with one task.");
  const plan = store.get("ordered-work");
  if (
    rows.some((row) => store.get(`stop:${row.id}`)) ||
    workers.some((worker) => worker.runId && store.get(`stopped-run:${worker.runId}`)) ||
    store.get(`task-review:${id}`)?.status === "required" ||
    plan?.items.some(
      (item) =>
        item.workId && ids.has(item.workId) && ["stopped", "deferred", "check"].includes(item.gate),
    )
  )
    throw new Error(
      "Resolve explicit stops, holds and user checks through their own controls before close-out.",
    );
  if (
    store
      .get("release-events", [])
      .some(
        (release) =>
          ids.has(store.get(`task-cleanup-owner:${release.id}`)?.workId ?? release.workId) &&
          store.get(`shipment-cleanup:${release.id}`)?.required &&
          store.get(`shipment-cleanup:${release.id}`)?.status !== "completed",
      )
  )
    throw new Error("Retain outstanding shipment cleanup obligations.");
  const snapshot = () =>
    JSON.stringify(
      rows.map((row) => [
        row.id !== conversationWorkId ? store.all("work", "id=?", row.id) : null,
        store.get(`workers:${row.id}`),
        store.get(`accepted-runs:${row.id}`),
        store.get(`stop:${row.id}`),
      ]),
    );
  const before = snapshot();
  const client = new T3ChatClient(store);
  const projections = new Map<string, Awaited<ReturnType<typeof read>>>();
  async function read(worker: WorkerRecord) {
    return client.request("orchestration.getThreadProjection", { threadId: worker.threadId });
  }
  try {
    for (const worker of workers) {
      // Closeout reads and cancels one worker at a time against mutable task gates.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const projection = await read(worker);
      if (
        projection.thread.id !== worker.threadId ||
        projection.thread.projectId !== worker.projectId
      )
        throw new Error("The selected worker identity changed.");
      if (
        !projection.thread.deletedAt &&
        (projection.runs.some((run) =>
          ["queued", "preparing", "starting", "running", "waiting"].includes(run.status),
        ) ||
          projection.runtimeRequests.some((request) => request.status === "pending") ||
          projection.subagents.some((child) =>
            ["pending", "queued", "running", "waiting"].includes(child.status),
          ))
      )
        throw new Error(
          "Stop or finish active work and resolve pending requests before close-out.",
        );
      projections.set(worker.threadId, projection);
    }
    if (snapshot() !== before || JSON.stringify(store.get("ordered-work")) !== JSON.stringify(plan))
      throw new Error("Task scope changed during close-out verification.");
    for (const worker of workers) {
      const projection = projections.get(worker.threadId);
      if (!projection) throw new Error("Close-out lost its verified worker projection.");
      if (!projection.thread.deletedAt) {
        const commandId = createHash("sha256")
          .update(JSON.stringify([requestId, worker.threadId]))
          .digest("hex");
        // Await each acknowledged cancellation before proceeding with task closeout.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await client.request(
          "orchestration.dispatchCommand",
          {
            type: "thread.delete",
            commandId,
            threadId: worker.threadId,
            expectedIdleRunIds: projection.runs.map((run) => run.id),
          },
          { mutation: true },
        );
        if (!(await read(worker)).thread.deletedAt)
          throw new Error("Native thread deletion is not confirmed; retry the same close-out.");
      }
    }
  } finally {
    client.close();
  }
  if (snapshot() !== before || JSON.stringify(store.get("ordered-work")) !== JSON.stringify(plan))
    throw new Error(
      "Task scope changed during native deletion; task records are retained. Inspect and retry close-out.",
    );
  const receipt: TaskCloseoutReceipt = {
    status: "closed-out",
    workId: id,
    recordedAt: new Date().toISOString(),
    removedWorkIds: [...ids].filter((rowId) => rowId !== conversationWorkId),
    deletedThreadIds: [...threads],
    ...(conversationWorkId && ids.has(conversationWorkId)
      ? { preservedConversationWorkId: conversationWorkId }
      : {}),
    restrictions: [
      "Native backend event journals and provider-side transcripts are retained; this is not secure erasure.",
      "Shared conversation messages, files, Git worktrees, shipment evidence and unrelated tasks are preserved.",
    ],
  };
  store.transaction(() => {
    // Only enumerated task namespaces and records with an exact owner are eligible.
    const prefixes = [
      "goal",
      "work-goal",
      "request-progress",
      "request-owner",
      "request-association",
      "owner-requests",
      "request-owners",
      "workers",
      "accepted-runs",
      "task-identity",
      "task-issue",
      "task-review",
      "task-status",
      "task-title",
      "task-current",
      "task-questions",
      "task-then",
      "request-next",
      "chat-retained-request",
      "task-activity",
      "task-resumption",
      "task-change",
      "task-budget-wait",
      "task-resume-authorization",
      "provider-outcome",
      "task-lifecycle",
      "task-user-acceptance",
      "task-dismissal",
      "task-target",
    ];
    for (const rowId of ids) {
      if (/^issue-[0-9a-f]{24}$/.test(rowId)) {
        store
          .statement("DELETE FROM settings WHERE key GLOB ? OR key GLOB ? OR key GLOB ?")
          .run(
            "task-issue-comment:" + rowId + ":*",
            "task-issue-receipt:" + rowId + ":*",
            "task-issue-link:*:" + rowId,
          );
      }
      for (const prefix of prefixes) {
        const key = `${prefix}:${rowId}`;
        store.statement("DELETE FROM settings WHERE key=?").run(key);
        store.changed("settings", key);
      }
      if (rowId !== conversationWorkId) store.statement("DELETE FROM work WHERE id=?").run(rowId);
      store.changed("work", rowId);
      store.set(`task-closed:${rowId}`, { taskId: id, recordedAt: receipt.recordedAt });
    }
    for (const row of store
      .statement(
        "SELECT key,value FROM settings WHERE key GLOB 'worker-report:*' OR key GLOB 'worker-handoff:*' OR key GLOB 'worker-capability:*' OR key GLOB 'task-lifecycle-command:*' OR key GLOB 'project-route:*' OR key GLOB 'native-mcp:*' OR key GLOB 'queued-launch:*' OR key GLOB 'focused-scope:*'",
      )
      .all()) {
      const value = JSON.parse(String(row.value));
      const ownerId = String(row.key).startsWith("queued-launch:")
        ? value.requestWorkId
        : (value.workId ?? value.event?.workId ?? value.receipt?.workId ?? value.contract?.workId);
      if (ids.has(ownerId)) {
        store.statement("DELETE FROM settings WHERE key=?").run(String(row.key));
        store.changed("settings", String(row.key));
      }
    }
    for (const rowId of ids) store.statement("DELETE FROM worker_wakes WHERE work_id=?").run(rowId);
    store.set(
      "queue",
      store.get("queue", []).filter((entry) => !ids.has(entry.workId)),
    );
    if (plan)
      store.set("ordered-work", {
        ...plan,
        version: plan.version + 1,
        items: plan.items.filter((item) => !item.workId || !ids.has(item.workId)),
      });
    for (const worker of workers)
      store.set(`closed-worker:${worker.environmentId}:${worker.threadId}`, { taskId: id });
    record(receipt);
  });
  return receipt;
}
