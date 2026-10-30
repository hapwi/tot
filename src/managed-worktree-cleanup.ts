import type { Store } from "./store.ts";
import { T3ChatClient } from "./chat/t3-client.ts";
import type { ManagedWorktreeCleanup } from "./shared/managed-worktree-cleanup.ts";
import { continuationGate } from "./autonomous-coordination.ts";

/** An advertised, path-scoped native operation. Never fall back to the old global sweep. */
export async function cleanupManagedWorktree(store: Store, target: ManagedWorktreeCleanup) {
  const environmentId = store.get("chat-t3-runtime")?.environmentId;
  for (const work of store.all("work")) {
    const ownsTarget = store.get(`workers:${work.id}`, []).some(worker =>
      worker.environmentId === environmentId && worker.projectId === target.projectId && target.threadIds.includes(worker.threadId));
    if (ownsTarget) {
      const gate = continuationGate(store, work.id);
      if (gate) throw new Error(gate);
    }
  }
  const client = new T3ChatClient(store);
  try {
    const descriptor = await client.descriptor();
    if (descriptor.capabilities?.totManagedWorktreeCleanup !== true)
      throw new Error("This Tot backend needs the managed-worktree cleanup update. No removal was attempted.");
    return await client.request("server.runStorageCleanup", { worktree: target }, { mutation: true, timeoutMs: 300000 });
  } finally {
    client.close();
  }
}
