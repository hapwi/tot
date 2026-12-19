import { ownerRequestId } from "./request-owner.ts";
import type { Store } from "./store.ts";
import { T3ChatClient } from "./chat/t3-client.ts";
import type { ManagedWorktreeCleanup } from "./shared/managed-worktree-cleanup.ts";
import { taskReview, taskCleanups } from "./task-lifecycle.ts";
import { continuationGate } from "./autonomous-coordination.ts";
import { cleanupRemoteBranch, verifiedGitHubOrigin } from "./remote-branch-cleanup.ts";
import { projectWorkerBindings, type ActingFor } from "./acting-for.ts";

/** Project-bot children use native delegation receipts, not the top-level worker list. */
export function projectBotCleanupOwners(store: Store, environmentId: string | undefined) {
  const owners = new Map<string, ActingFor[]>();
  if (!environmentId) return owners;
  for (const owner of projectWorkerBindings(store, environmentId)) {
    const group = owners.get(owner.originId);
    if (group) group.push(owner);
    else owners.set(owner.originId, [owner]);
  }
  return owners;
}

export function recordedCleanupWorkers(store: Store, workId: string, children?: ActingFor[]) {
  return [
    ...store.get(`workers:${workId}`, []),
    ...store.get(`accepted-runs:${workId}`, []),
    ...(children ?? []),
  ];
}

export type WorkerDeleteCleanup = {
  projectId: string;
  threadId: string;
  path: string;
  branch: string;
};
export const workerDeleteCleanupKey = (environmentId: string, threadId: string) =>
  `managed-worker-delete:${environmentId}:${threadId}`;

/** Revalidate native ownership after local closeout, before deleting the delivered remote ref. */
export async function cleanupManagedRemoteBranch(
  store: Store,
  rpc: Pick<T3ChatClient, "shellSnapshot">,
  target: ManagedWorktreeCleanup,
  assertCurrent = () => {},
  remove = cleanupRemoteBranch,
  ownedRemoteRepository?: string,
) {
  const assertOwners = () => {
    assertCurrent();
    if (
      store.get("connection")?.owner !== "tot" ||
      store.get("connection")?.environmentId !== store.get("chat-t3-runtime")?.environmentId
    )
      throw new Error("The owning Tot backend changed; remote branch retained.");
    assertManagedCleanupOwners(store, target);
  };
  assertOwners();
  const shell = await rpc.shellSnapshot();
  const project = shell.projects.find((project) => project.id === target.projectId);
  if (!project?.workspaceRoot)
    throw new Error("The project root is unavailable; remote branch retained.");
  const verifyBindings = async () => {
    assertOwners();
    const current = await rpc.shellSnapshot();
    if (
      !current.projects.some(
        (entry) => entry.id === target.projectId && entry.workspaceRoot === project.workspaceRoot,
      )
    )
      throw new Error("The project root changed; remote branch retained.");
    const conflict = "A native thread still uses this branch or checkout; remote branch retained.";
    const checked = new Set<string>();
    for (const thread of [...current.threads, ...current.archivedThreads]) {
      const owner = target.threadIds.includes(thread.id);
      if (thread.worktreePath === target.path ||
          (owner && (thread.pinnedAt || thread.activeRunId || thread.pendingRuntimeRequest ||
            thread.pendingBackgroundTasks?.length || thread.settledOverride === "active")))
        throw new Error(conflict);
      if (thread.branch !== target.branch) continue;
      if (!ownedRemoteRepository || owner || thread.projectId === target.projectId) throw new Error(conflict);
      const other = current.projects.find(entry => entry.id === thread.projectId);
      if (!other?.workspaceRoot) throw new Error(conflict);
      // Branch names only collide on the same remote. Unknown destinations remain protected.
      for (const root of [other.workspaceRoot, thread.worktreePath]) {
        if (!root || checked.has(root)) continue;
        const repo = await verifiedGitHubOrigin(root).catch(() => null);
        if (!repo || repo.toLowerCase() === ownedRemoteRepository.toLowerCase()) throw new Error(conflict);
        checked.add(root);
      }
    }
    assertOwners();
  };
  await verifyBindings();
  return remove(
    project.workspaceRoot,
    target.branch,
    target.expectedHead,
    verifyBindings,
    undefined,
    ownedRemoteRepository,
  );
}

/** An advertised, path-scoped native operation. Never fall back to the old global sweep. */
export function assertManagedCleanupOwners(store: Store, target: ManagedWorktreeCleanup) {
  const environmentId = store.get("chat-t3-runtime")?.environmentId;
  const knownOwners = new Set<string>();
  const targetThreads = new Set(target.threadIds);
  if (target.deletedOwner) {
    const [id] = target.threadIds;
    const intent =
      id && store.get<WorkerDeleteCleanup>(workerDeleteCleanupKey(environmentId ?? "", id));
    if (
      target.threadIds.length !== 1 ||
      !intent ||
      intent.projectId !== target.projectId ||
      intent.path !== target.path ||
      intent.branch !== target.branch
    )
      throw new Error("No exact worker deletion receipt matches this checkout.");
    knownOwners.add(id);
  }
  const children = projectBotCleanupOwners(store, environmentId);
  if (
    !target.discardLocalChanges &&
    store.db
      .prepare(
        "SELECT 1 FROM settings WHERE key GLOB 'project-worktree-cleanup:*' AND json_extract(value, '$.target.path') = ? AND json_extract(value, '$.target.branch') = ? AND json_extract(value, '$.target.projectId') = ? AND (json_extract(value, '$.status') = 'kept' OR (json_extract(value, '$.status') = 'pending' AND ? = 0)) LIMIT 1",
      )
      .get(target.path, target.branch, target.projectId, Number(Boolean(target.projectBotCleanup)))
  )
    throw new Error("An existing worktree cleanup decision must be honored.");
  const workIds = new Set([...store.all("work").map((work) => work.id), ...children.keys()]);
  for (const workId of workIds) {
    const owners = recordedCleanupWorkers(store, workId, children.get(workId)).filter(
      (worker) =>
        worker.environmentId === environmentId &&
        worker.projectId === target.projectId &&
        targetThreads.has(worker.threadId),
    );
    const ownsTarget = owners.length > 0;
    if (ownsTarget) {
      const gate = continuationGate(store, workId, { deletedWorker: target.deletedOwner });
      if (gate) throw new Error(gate);
      if (
        !target.deletedOwner &&
        (store.get(`stop:${workId}`) ||
          owners.some(
            (owner) =>
              (owner.runId && store.get(`stopped-run:${owner.runId}`)) ||
              ("taskId" in owner && owner.taskId && store.get(`stop:${owner.taskId}`)),
          ))
      )
        throw new Error("An owner was stopped; retain its checkout.");
      if (
        !target.discardLocalChanges &&
        (store.get(`task-review:${ownerRequestId(store, workId)}`)?.status === "required" ||
          taskReview(store, workId))
      )
        throw new Error("Owner still requires task review.");
      if (
        store
          .get("pending-input-records", [])
          .some(
            (input) =>
              ["pending", "unverified"].includes(input.status) &&
              owners.some(
                (owner) =>
                  owner.environmentId === input.environmentId && owner.threadId === input.threadId,
              ),
          )
      )
        throw new Error("Owner has unresolved input.");
      if (
        !target.discardLocalChanges &&
        store
          .get("release-events", [])
          .some(
            (release) =>
              release.workId === workId &&
              store.get(`shipment-cleanup:${release.id}`)?.required &&
              store.get(`shipment-cleanup:${release.id}`)?.status !== "completed",
          )
      )
        throw new Error("Owner has unresolved shipment closeout.");
      if (!target.discardLocalChanges && taskCleanups(store, workId).length)
        throw new Error("Owner has unresolved delivery closeout.");
      const handoff = store.db
        .prepare(
          "SELECT value FROM settings WHERE key GLOB 'worker-report:*' AND json_extract(value,'$.event.workId')=? AND json_extract(value,'$.event.update.kind')='worker-handoff' AND json_extract(value,'$.phase') IN ('pending','dispatching','retry-blocked','uncertain')",
        )
        .all(workId)
        .some((row) => {
          const report = JSON.parse(String(row.value)) as { key?: string; phase: string };
          // Report copies retain their initial phase. The wake owns current delivery state, and a
          // settled wake is deleted a week later, so a missing wake was delivered long ago.
          const phase = report.key
            ? store.get<{ phase: string }>(report.key)?.phase
            : report.phase;
          return ["pending", "dispatching", "retry-blocked", "uncertain"].includes(phase ?? "");
        });
      if (handoff && !target.discardLocalChanges)
        throw new Error("Owner has unresolved result delivery.");
      for (const owner of owners) knownOwners.add(owner.threadId);
    }
  }
  if (!target.threadIds.length || target.threadIds.some((id) => !knownOwners.has(id)))
    throw new Error("Cleanup is limited to Tot's recorded project workers; an owner is unknown.");
}

export async function cleanupManagedWorktree(store: Store, target: ManagedWorktreeCleanup) {
  assertManagedCleanupOwners(store, target);
  const client = new T3ChatClient(store);
  try {
    const descriptor = await client.descriptor();
    if (descriptor.capabilities?.totManagedWorktreeProvenance !== true)
      throw new Error(
        "This Tot backend needs the managed-worktree cleanup update. No removal was attempted.",
      );
    if (target.discardLocalChanges && descriptor.capabilities?.totManagedWorktreeDiscard !== true)
      throw new Error(
        "This Tot backend needs explicit-discard cleanup support. No removal was attempted.",
      );
    const environmentId = store.get("chat-t3-runtime")!.environmentId;
    const pending = store.get<{ environmentId: string; target: ManagedWorktreeCleanup }[]>(
      "managed-closeout-pending",
      [],
    );
    // A later explicit permission replaces the conservative retry for the same exact owners and tip.
    const sameCheckout = (item: (typeof pending)[number]) =>
      item.environmentId === environmentId &&
      item.target.projectId === target.projectId &&
      Boolean(item.target.deletedOwner) === Boolean(target.deletedOwner) &&
      item.target.path === target.path &&
      item.target.branch === target.branch &&
      item.target.expectedHead === target.expectedHead &&
      JSON.stringify([...item.target.threadIds].sort()) ===
        JSON.stringify([...target.threadIds].sort());
    if (
      !pending.some(
        (item) => sameCheckout(item) && JSON.stringify(item.target) === JSON.stringify(target),
      )
    )
      store.set("managed-closeout-pending", [
        ...pending.filter((item) => !sameCheckout(item)),
        { environmentId, target },
      ]);
    const report = await client.request(
      "server.runStorageCleanup",
      { worktree: target },
      { mutation: true, timeoutMs: 300000 },
    );
    const entry = report.entries.find(item => item.path === target.path);
    if (entry && (entry.outcome === "removed" || /^worktree removed;/i.test(entry.reason))) {
      // Main, project bots and the background sweep all retire the worker as soon as
      // native removal is confirmed. Never reuse its checkout while remote cleanup waits.
      const localRemoved = entry.outcome === "removed";
      const pendingRemote = localRemoved && Boolean(entry.ownedRemoteRepository);
      const checkedAt = Date.now();
      store.transaction(() => {
        for (const id of target.threadIds) {
          store.set(`merged-worker-closeout:${environmentId}:${id}`, { target, checkedAt });
          store.set(`managed-closeout-worker-status:${environmentId}:${id}`, {
            target, checkedAt, localRemoved,
            outcome: pendingRemote ? "kept" : entry.outcome,
            reason: pendingRemote ? "Remote branch cleanup pending." : entry.reason,
            localReason: entry.reason, ownedRemoteRepository: entry.ownedRemoteRepository,
            ...(localRemoved && entry.bytes != null ? { bytesFreed: entry.bytes } : {}),
          });
        }
      });
    }
    return report;
  } finally {
    client.close();
  }
}
