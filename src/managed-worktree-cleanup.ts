import type { Store } from "./store.ts";
import { T3ChatClient } from "./chat/t3-client.ts";
import type { ManagedWorktreeCleanup } from "./shared/managed-worktree-cleanup.ts";
import { continuationGate } from "./autonomous-coordination.ts";

/** An advertised, path-scoped native operation. Never fall back to the old global sweep. */
export function assertManagedCleanupOwners(store: Store, target: ManagedWorktreeCleanup) {
  const environmentId = store.get("chat-t3-runtime")?.environmentId;
  const knownOwners = new Set<string>();
  for (const work of store.all("work")) {
    const owners = [
      ...store.get(`workers:${work.id}`, []),
      ...store.get(`accepted-runs:${work.id}`, []),
    ].filter(
      (worker) =>
        worker.environmentId === environmentId &&
        worker.projectId === target.projectId &&
        target.threadIds.includes(worker.threadId),
    );
    const ownsTarget = owners.length > 0;
    if (ownsTarget) {
      const gate = continuationGate(store, work.id);
      if (gate) throw new Error(gate);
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
    if (descriptor.capabilities?.totManagedWorktreeCleanup !== true)
      throw new Error(
        "This Tot backend needs the managed-worktree cleanup update. No removal was attempted.",
      );
    return await client.request(
      "server.runStorageCleanup",
      { worktree: target },
      { mutation: true, timeoutMs: 300000 },
    );
  } finally {
    client.close();
  }
}
