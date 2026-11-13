import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.ts";
import type { T3ChatClient } from "./chat/t3-client.ts";
import { cleanupManagedWorktree, cleanupManagedRemoteBranch } from "./managed-worktree-cleanup.ts";
import { errorMessage } from "./shared/json.ts";

type Target = import("./shared/managed-worktree-cleanup.ts").ManagedWorktreeCleanup;
type Pending = { environmentId: string; target: Target };
type Receipt = {
  outcome: "removed" | "kept" | "failed";
  reason: string;
  checkedAt: number;
  localRemoved?: boolean;
  /** Consecutive checks that kept the checkout for the same reason. */
  repeats?: number;
};
/** A checkout kept again for the same reason waits longer each time, up to an hour. */
export const recheckAfterMs = (receipt: Pick<Receipt, "repeats">) =>
  Math.min(300_000 * 2 ** (receipt.repeats ?? 0), 3_600_000);
const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const execute = promisify(execFile);
const inactive = new Set([
  "idle",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
  "rolled_back",
]);
const gitRead = async (cwd: string, args: string[]) =>
  (
    await execute("git", ["--no-optional-locks", "-C", cwd, ...args], {
      timeout: 10000,
      maxBuffer: 65536,
    })
  ).stdout.trim();
export const inspectCheckout = async (root: string, path: string) => {
  const remotes = (await gitRead(root, ["remote"])).split("\n");
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("The checkout has no delivery remote.");
  const defaultRef = await gitRead(root, ["symbolic-ref", `refs/remotes/${remote}/HEAD`]).catch(
    async () => {
      const advertised = await gitRead(root, ["ls-remote", "--symref", remote, "HEAD"]);
      const branch = advertised.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
      if (!branch) throw new Error("The delivery remote does not advertise its default branch.");
      return `refs/remotes/${remote}/${branch}`;
    },
  );
  const branch = defaultRef.slice(`refs/remotes/${remote}/`.length);
  await gitRead(root, ["fetch", "--no-tags", remote, `refs/heads/${branch}:${defaultRef}`]);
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
  private removeRemote: (target: Target) => Promise<unknown>;

  constructor(
    store: Store,
    rpc: Pick<T3ChatClient, "shellSnapshot">,
    notify: () => void = () => {},
    inspect = inspectCheckout,
    removeRemote: (target: Target) => Promise<unknown> = (target) =>
      cleanupManagedRemoteBranch(store, rpc, target),
  ) {
    this.store = store;
    this.rpc = rpc;
    this.notify = notify;
    this.inspect = inspect;
    this.removeRemote = removeRemote;
  }

  reconcile() {
    if (this.closed) return Promise.resolve();
    return (this.pending ??= this.run()
      .catch((error) => this.store.set("merged-worktree-cleanup-error", errorMessage(error)))
      .finally(() => {
        this.pending = null;
      }));
  }

  close() {
    this.closed = true;
  }

  private async run() {
    const { store } = this;
    const environmentId = store.get("chat-t3-runtime")?.environmentId;
    if (
      !environmentId ||
      store.get("connection")?.owner !== "tot" ||
      store.get("connection")?.environmentId !== environmentId
    )
      return;
    const candidates = store
      .all("work")
      .flatMap((work) =>
        [
          ...store.get(`workers:${work.id}`, []),
          ...store.get(`accepted-runs:${work.id}`, []),
        ].filter((worker) => worker.environmentId === environmentId),
      );
    const pending = store
      .get<Pending[]>("managed-closeout-pending", [])
      .filter((item) => item.environmentId === environmentId);
    if (!candidates.length && !pending.length) return;
    const snapshot = await this.rpc.shellSnapshot();
    const threads = [...snapshot.threads, ...snapshot.archivedThreads];
    const visited = new Set<string>();
    const attempt = async (requested: Target) => {
      const target =
        store
          .get<Pending[]>("managed-closeout-pending", [])
          .find(
            (item) =>
              item.environmentId === environmentId &&
              item.target.path === requested.path &&
              item.target.branch === requested.branch &&
              item.target.expectedHead === requested.expectedHead &&
              item.target.projectId === requested.projectId &&
              JSON.stringify([...item.target.threadIds].sort()) ===
                JSON.stringify([...requested.threadIds].sort()),
          )?.target ?? requested;
      const key = `merged-worktree-cleanup:${createHash("sha256")
        .update(
          JSON.stringify([
            environmentId,
            { ...target, deliveredCommit: undefined },
            "commit-delivery-v4",
          ]),
        )
        .digest("hex")}`;
      const previous = store.get<Receipt>(key);
      if (
        previous?.outcome === "removed" ||
        (previous && Date.now() - previous.checkedAt < recheckAfterMs(previous))
      )
        return;
      const saved = store.get<Pending[]>("managed-closeout-pending", []);
      if (
        !saved.some(
          (item) =>
            item.environmentId === environmentId &&
            JSON.stringify(item.target) === JSON.stringify(target),
        )
      )
        store.set("managed-closeout-pending", [...saved, { environmentId, target }]);
      let receipt: Receipt;
      try {
        const entry = previous?.localRemoved
          ? { outcome: "removed" as const, reason: "Delivered checkout closed out." }
          : (await cleanupManagedWorktree(store, target)).entries.find(
              (entry) => entry.path === target.path,
            );
        receipt = {
          outcome: entry?.outcome ?? "failed",
          reason: entry?.reason ?? "No exact cleanup result was returned.",
          checkedAt: Date.now(),
          localRemoved: entry?.outcome === "removed",
        };
        if (receipt.localRemoved) {
          // Persist native success before the network call so a remote retry never repeats removal.
          store.set(key, {
            ...receipt,
            outcome: "kept",
            reason: "Remote branch cleanup pending.",
            target,
          });
          try {
            await this.removeRemote(target);
            receipt.reason =
              "Delivered worktree and local/remote branches removed; main synchronized.";
          } catch (error) {
            receipt.outcome = "kept";
            receipt.reason = `Worktree removed; remote branch retained: ${errorMessage(error)}`;
          }
        }
      } catch (error) {
        receipt = { outcome: "kept", reason: errorMessage(error), checkedAt: Date.now() };
      }
      if (
        receipt.outcome !== "removed" &&
        previous?.outcome === receipt.outcome &&
        previous.reason === receipt.reason
      )
        receipt.repeats = (previous.repeats ?? 0) + 1;
      if (receipt.outcome === "removed" || /^worktree removed;/i.test(receipt.reason))
        for (const id of target.threadIds)
          store.set(`merged-worker-closeout:${environmentId}:${id}`, {
            target,
            checkedAt: receipt.checkedAt,
          });
      for (const id of target.threadIds)
        store.set(`managed-closeout-worker-status:${environmentId}:${id}`, { ...receipt, target });
      store.set(key, { ...receipt, target });
      store.set(`managed-closeout-status:${environmentId}:${target.path}`, { ...receipt, target });
      if (receipt.outcome === "removed") {
        store.set(
          "managed-closeout-pending",
          store
            .get<Pending[]>("managed-closeout-pending", [])
            .filter(
              (item) =>
                item.environmentId !== environmentId ||
                JSON.stringify(item.target) !== JSON.stringify(target),
            ),
        );
      }
      this.notify();
    };
    // Native verification resumes only a journaled exact closeout after its path vanished.
    for (const item of pending) {
      if (this.closed) return;
      if (
        !threads.some(
          (thread) => thread.worktreePath && resolve(thread.worktreePath) === item.target.path,
        )
      )
        // Cleanup mutates shared checkout state; settle each retained attempt before the next.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await attempt(item.target);
    }
    const projectsById = new Map(
      [...snapshot.projects].reverse().map((project) => [project.id, project]),
    );
    for (const worker of candidates) {
      if (this.closed) break;
      const thread = threads.find(
        (thread) => thread.id === worker.threadId && thread.projectId === worker.projectId,
      );
      const project = worker.projectId ? projectsById.get(worker.projectId) : undefined;
      if (!thread?.worktreePath || !thread.branch || !project?.workspaceRoot) continue;
      const path = resolve(thread.worktreePath);
      const owners = threads.filter(
        (thread) => thread.worktreePath && resolve(thread.worktreePath) === path,
      );
      if (
        owners.some(
          (thread) =>
            !inactive.has(thread.status) ||
            thread.activeRunId ||
            thread.pendingRuntimeRequest ||
            thread.pendingBackgroundTasks?.length,
        )
      ) {
        const reason = "Owner is active or has pending work.";
        // Rewriting an unchanged status every pass would invalidate every task read for nothing.
        if (
          store.get<Receipt>(`managed-closeout-status:${environmentId}:${path}`)?.reason !== reason
        )
          store.set(`managed-closeout-status:${environmentId}:${path}`, {
            outcome: "kept",
            reason,
            checkedAt: Date.now(),
          });
        continue;
      }
      if (visited.has(path)) continue;
      visited.add(path);
      // A checkout checked recently waits out its backoff before Git is asked again: inspection
      // fetches the delivery remote, and every inactive checkout was otherwise fetched each minute.
      const status = store.get<Receipt>(`managed-closeout-status:${environmentId}:${path}`);
      if (
        status &&
        status.reason !== "Owner is active or has pending work." &&
        (status.outcome === "removed" || Date.now() - status.checkedAt < recheckAfterMs(status))
      )
        continue;
      // Inspect and retire one worktree at a time while shared checkout safety gates can change.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const commits = await this.inspect(project.workspaceRoot, path).catch(() => null);
      if (!commits || !sha(commits.expectedHead) || !sha(commits.deliveredCommit)) {
        const retained = pending.find(
          (item) => item.target.path === path && item.target.branch === thread.branch,
        );
        if (retained) await attempt(retained.target);
        else
          store.set(`managed-closeout-status:${environmentId}:${path}`, {
            outcome: "kept",
            reason: "Checkout or default branch inspection unavailable.",
            checkedAt: Date.now(),
          });
        continue;
      }
      const target = {
        projectId: thread.projectId,
        path,
        branch: thread.branch,
        ...commits,
        threadIds: owners.map((thread) => thread.id),
      };
      await attempt(target);
    }
  }
}
