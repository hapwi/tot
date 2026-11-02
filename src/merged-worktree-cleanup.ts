import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.ts";
import type { T3ChatClient } from "./chat/t3-client.ts";
import { cleanupManagedWorktree } from "./managed-worktree-cleanup.ts";
import { errorMessage } from "./shared/json.ts";

type Receipt = { outcome: "removed" | "kept" | "failed"; reason: string; checkedAt: number };
const sha = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const execute = promisify(execFile);
const gitRead = async (cwd: string, args: string[]) =>
  (await execute("git", ["--no-optional-locks", "-C", cwd, ...args], { timeout: 10000, maxBuffer: 65536 })).stdout.trim();
const inspectCheckout = async (root: string, path: string) => {
  const remotes = (await gitRead(root, ["remote"])).split("\n");
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("The checkout has no delivery remote.");
  const defaultRef = await gitRead(root, ["symbolic-ref", `refs/remotes/${remote}/HEAD`]);
  const [expectedHead, deliveredCommit] = await Promise.all([
    gitRead(path, ["rev-parse", "--verify", "HEAD"]),
    gitRead(root, ["rev-parse", "--verify", defaultRef]),
  ]);
  return { expectedHead, deliveredCommit };
};

/** Run with the existing PR refresh, independently of model replies and approval wording. */
export class MergedWorktreeCleanup {
  private pending: Promise<void> | null = null;
  private closed = false;
  private store: Store;
  private rpc: Pick<T3ChatClient, "shellSnapshot">;
  private notify: () => void;
  private inspect: typeof inspectCheckout;

  constructor(
    store: Store,
    rpc: Pick<T3ChatClient, "shellSnapshot">,
    notify: () => void = () => {},
    inspect = inspectCheckout,
  ) {
    this.store = store;
    this.rpc = rpc;
    this.notify = notify;
    this.inspect = inspect;
  }

  reconcile() {
    if (this.closed) return Promise.resolve();
    return this.pending ??= this.run()
      .catch(error => this.store.set("merged-worktree-cleanup-error", errorMessage(error)))
      .finally(() => { this.pending = null; });
  }

  close() { this.closed = true; }

  private async run() {
    const { store } = this;
    const environmentId = store.get("chat-t3-runtime")?.environmentId;
    if (!environmentId || store.get("connection")?.owner !== "tot" ||
        store.get("connection")?.environmentId !== environmentId) return;
    const candidates = store.all("work").flatMap(work =>
      [...store.get(`workers:${work.id}`, []), ...store.get(`accepted-runs:${work.id}`, [])]
        .filter(worker => worker.environmentId === environmentId));
    if (!candidates.length) return;
    const snapshot = await this.rpc.shellSnapshot();
    const threads = [...snapshot.threads, ...snapshot.archivedThreads];
    const visited = new Set<string>();
    for (const worker of candidates) {
      if (this.closed) break;
      const thread = threads.find(thread => thread.id === worker.threadId && thread.projectId === worker.projectId);
      const project = snapshot.projects.find(project => project.id === worker.projectId);
      if (!thread?.worktreePath || !thread.branch || !project?.workspaceRoot) continue;
      const path = resolve(thread.worktreePath);
      const owners = threads.filter(thread => thread.worktreePath && resolve(thread.worktreePath) === path);
      if (owners.some(thread => thread.status !== "completed" || thread.activeRunId ||
          thread.pendingRuntimeRequest || thread.pendingBackgroundTasks?.length)) continue;
      if (visited.has(path)) continue;
      visited.add(path);
      const commits = await this.inspect(project.workspaceRoot, path).catch(() => null);
      if (!commits || !sha(commits.expectedHead) || !sha(commits.deliveredCommit)) continue;
      const target = { projectId: thread.projectId, path, branch: thread.branch,
        ...commits, threadIds: owners.map(thread => thread.id) };
      const key = `merged-worktree-cleanup:${createHash("sha256").update(JSON.stringify([environmentId, { ...target, deliveredCommit: undefined }, "commit-delivery-v3"])).digest("hex")}`;
      const previous = store.get<Receipt>(key);
      if (previous?.outcome === "removed" || (previous && Date.now() - previous.checkedAt < 300_000)) continue;
      let receipt: Receipt;
      try {
        const result = await cleanupManagedWorktree(store, target);
        const entry = result.entries.find(entry => entry.path === path) ?? result.entries.find(entry => entry.outcome === "failed");
        receipt = { outcome: entry?.outcome ?? "failed", reason: entry?.reason ?? "No exact cleanup result was returned.", checkedAt: Date.now() };
      } catch (error) {
        receipt = { outcome: "kept", reason: errorMessage(error), checkedAt: Date.now() };
      }
      store.set(key, { ...receipt, target });
      if (receipt.outcome === "removed") this.notify();
    }
  }
}
