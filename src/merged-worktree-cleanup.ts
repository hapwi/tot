import { workerReviewPending } from "./worker-pull-requests.ts";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Store } from "./store.ts";
import type { T3ChatClient } from "./chat/t3-client.ts";
import {
  cleanupManagedWorktree,
  cleanupManagedRemoteBranch,
  recordedCleanupWorkers,
  projectBotCleanupOwners,
  workerDeleteCleanupKey,
  type WorkerDeleteCleanup,
} from "./managed-worktree-cleanup.ts";
import { errorMessage, isRecord } from "./shared/json.ts";

type Target = import("./shared/managed-worktree-cleanup.ts").ManagedWorktreeCleanup;
type Pending = { environmentId: string; target: Target };
type Receipt = {
  outcome: "removed" | "kept" | "failed";
  reason: string;
  checkedAt: number;
  localRemoved?: boolean;
  localReason?: string;
  ownedRemoteRepository?: string;
  /** Consecutive checks that kept the checkout for the same reason. */
  repeats?: number;
};
/** A checkout kept again for the same reason waits longer each time, up to an hour. */
export const recheckAfterMs = (receipt: Pick<Receipt, "repeats">) =>
  Math.min(300_000 * 2 ** (receipt.repeats ?? 0), 3_600_000);
/** Kept only because the work had not reached main yet: a newer main may settle it. */
const awaitingDelivery = (reason: string | undefined) =>
  /merged delivery|not on the default branch|delivered commit/i.test(reason ?? "");
const sha = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const execute = promisify(execFile);
const gitRead = async (cwd: string, args: string[]) =>
  (
    await execute("git", ["--no-optional-locks", "-C", cwd, ...args], {
      timeout: 10000,
      maxBuffer: 65536,
    })
  ).stdout.trim();
/** Fetches the project's default branch and returns its tip. */
export const defaultBranchTip = async (root: string) => {
  const remotes = (await gitRead(root, ["remote"])).split("\n");
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("The checkout has no delivery remote.");
  const advertised = await gitRead(root, ["ls-remote", "--symref", remote, "HEAD"]);
  const branch = advertised.match(/^ref: refs\/heads\/(.+)\tHEAD$/m)?.[1];
  if (!branch) throw new Error("The delivery remote does not advertise its default branch.");
  const defaultRef = `refs/remotes/${remote}/${branch}`;
  await gitRead(root, ["fetch", "--no-tags", remote, `refs/heads/${branch}:${defaultRef}`]);
  return gitRead(root, ["rev-parse", "--verify", defaultRef]);
};
export const inspectCheckout = async (
  root: string,
  path: string,
  sharedTip?: () => Promise<string>,
) => {
  const [expectedHead, deliveredCommit] = await Promise.all([
    gitRead(path, ["rev-parse", "--verify", "HEAD"]),
    sharedTip ? sharedTip() : defaultBranchTip(root),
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
  private removeRemote: (target: Target, ownedRemoteRepository: string) => Promise<unknown>;
  private tip: typeof defaultBranchTip;

  constructor(
    store: Store,
    rpc: Pick<T3ChatClient, "shellSnapshot">,
    notify: () => void = () => {},
    inspect = inspectCheckout,
    removeRemote: (target: Target, ownedRemoteRepository: string) => Promise<unknown> = (
      target,
      repository,
    ) => cleanupManagedRemoteBranch(store, rpc, target, undefined, undefined, repository),
    tip = defaultBranchTip,
  ) {
    this.store = store;
    this.rpc = rpc;
    this.notify = notify;
    this.inspect = inspect;
    this.removeRemote = removeRemote;
    this.tip = tip;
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
    const children = projectBotCleanupOwners(store, environmentId);
    const candidates = [
      ...new Set([...store.all("work").map((work) => work.id), ...children.keys()]),
    ].flatMap((id) =>
      recordedCleanupWorkers(store, id, children.get(id)).filter(
        (worker) => worker.environmentId === environmentId,
      ),
    );
    const pending = store
      .get<Pending[]>("managed-closeout-pending", [])
      .filter((item) => item.environmentId === environmentId);
    const deletions = store.db
      .prepare("SELECT value FROM settings WHERE key GLOB ?")
      .all(workerDeleteCleanupKey(environmentId, "*"))
      .map((row) => JSON.parse(String(row.value)) as WorkerDeleteCleanup);
    if (!candidates.length && !pending.length && !deletions.length) return;
    const snapshot = await this.rpc.shellSnapshot();
    const threads = [...snapshot.threads, ...snapshot.archivedThreads];
    const threadById = new Map(threads.map((thread) => [thread.id, thread]));
    const byCheckout = new Map<string, typeof threads>();
    for (const thread of threads) {
      if (!thread.worktreePath) continue;
      const path = resolve(thread.worktreePath);
      const group = byCheckout.get(path);
      if (group) group.push(thread);
      else byCheckout.set(path, [thread]);
    }
    const visited = new Set<string>();
    // A checkout kept because its work was not on main yet is checked again as soon as main moves,
    // instead of waiting out a backoff of up to an hour. One fetch per project per pass, and only
    // for projects with a checkout in backoff.
    const tips = new Map<string, Promise<string>>();
    const deliveryTip = (root: string) => {
      let tip = tips.get(root);
      if (!tip) {
        tip = this.tip(root);
        tips.set(root, tip);
      }
      return tip;
    };
    const mainMoved = async (root: string, checkedAgainst: string | undefined) => {
      if (!sha(checkedAgainst)) return false;
      const current = await deliveryTip(root).catch(() => null);
      return sha(current) && current !== checkedAgainst;
    };
    /**
     * `fresh`: the checkout still exists and was just inspected. Its pending closeout for the same
     * worktree is replaced rather than joined by another entry that could never match again.
     */
    const attempt = async (requested: Target, fresh = false) => {
      const saved = store
        .get<Pending[]>("managed-closeout-pending", [])
        .find(
          (item) =>
            item.environmentId === environmentId &&
            Boolean(item.target.deletedOwner) === Boolean(requested.deletedOwner) &&
            item.target.path === requested.path &&
            item.target.branch === requested.branch &&
            item.target.expectedHead === requested.expectedHead &&
            item.target.projectId === requested.projectId &&
            JSON.stringify([...item.target.threadIds].sort()) ===
              JSON.stringify([...requested.threadIds].sort()),
        )?.target;
      // An explicitly authorized discard resumes with exactly the target it was authorized for.
      // Any other saved closeout of a still-present checkout takes the freshly inspected
      // delivered commit, so a newer main is verified instead of being swapped back for the
      // one checked before.
      const target = saved
        ? fresh && !saved.discardLocalChanges
          ? { ...saved, deliveredCommit: requested.deliveredCommit }
          : saved
        : requested;
      const key = `merged-worktree-cleanup:${createHash("sha256")
        .update(
          JSON.stringify([
            environmentId,
            { ...target, deliveredCommit: undefined },
            "owned-commit-delivery-v1",
          ]),
        )
        .digest("hex")}`;
      const previous = store.get<Receipt & { target?: Target }>(key);
      if (
        previous?.outcome === "removed" ||
        (previous &&
          Date.now() - previous.checkedAt < recheckAfterMs(previous) &&
          // A newer main is a new delivery to verify, not a repeat of the same refusal. Other
          // refusals (local files, an active owner) do not depend on main and keep their backoff.
          (previous.target?.deliveredCommit === target.deliveredCommit ||
            !awaitingDelivery(previous.reason)))
      )
        return;
      const pending = store.get<Pending[]>("managed-closeout-pending", []);
      if (
        !pending.some(
          (item) =>
            item.environmentId === environmentId &&
            JSON.stringify(item.target) === JSON.stringify(target),
        )
      )
        store.set("managed-closeout-pending", [
          ...pending.filter(
            (item) =>
              !fresh || item.environmentId !== environmentId || item.target.path !== target.path,
          ),
          { environmentId, target },
        ]);
      let receipt: Receipt;
      try {
        const entry = previous?.localRemoved
          ? {
              outcome: "removed" as const,
              reason: previous.localReason ?? "Delivered checkout closed out.",
              ownedRemoteRepository: previous.ownedRemoteRepository,
            }
          : (await cleanupManagedWorktree(store, target)).entries.find(
              (entry) => entry.path === target.path,
            );
        receipt = {
          outcome: entry?.outcome ?? "failed",
          reason: entry?.reason ?? "No exact cleanup result was returned.",
          checkedAt: Date.now(),
          localRemoved: entry?.outcome === "removed",
          ownedRemoteRepository: entry?.ownedRemoteRepository,
        };
        if (receipt.localRemoved) receipt.localReason = receipt.reason;
        // Older hosts also report partial success when a later branch check fails.
        if (receipt.localRemoved || /^worktree removed;/i.test(receipt.reason)) {
          // A slow or interrupted remote delete must never make the retired worker reusable.
          for (const id of target.threadIds)
            store.set(`merged-worker-closeout:${environmentId}:${id}`, {
              target,
              checkedAt: receipt.checkedAt,
            });
        }
        if (receipt.localRemoved && !receipt.ownedRemoteRepository) {
          receipt.reason += " Remote refs left untouched because their ownership was not verified.";
        }
        if (receipt.localRemoved && receipt.ownedRemoteRepository) {
          // Persist native success before the network call so a remote retry never repeats removal.
          store.set(key, {
            ...receipt,
            outcome: "kept",
            reason: "Remote branch cleanup pending.",
            target,
          });
          try {
            const remote = await this.removeRemote(target, receipt.ownedRemoteRepository);
            receipt.reason = `${receipt.localReason} ${
              isRecord(remote) && remote.status === "absent"
                ? "No remote branch exists."
                : "Remote branch cleanup complete."
            }`;
          } catch (error) {
            receipt.outcome = "kept";
            receipt.reason = `Worktree removed; remote branch retained: ${errorMessage(error)}. ${receipt.localReason}`;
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
      for (const id of target.threadIds)
        store.set(`managed-closeout-worker-status:${environmentId}:${id}`, { ...receipt, target });
      store.set(key, { ...receipt, target });
      store.set(`managed-closeout-status:${environmentId}:${target.path}`, { ...receipt, target });
      // A pending closeout whose checkout is gone and that no thread is bound to has nothing left
      // to clean; retrying it forever only repeats the same refusal.
      const settled =
        receipt.outcome === "removed" ||
        (receipt.reason === "No exact managed checkout binding matches this closeout." &&
          !existsSync(target.path));
      if (settled) {
        if (target.deletedOwner && target.threadIds.length === 1)
          store.delete(workerDeleteCleanupKey(environmentId, target.threadIds[0]!));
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
      if (!byCheckout.has(item.target.path))
        // Cleanup mutates shared checkout state; settle each retained attempt before the next.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop
        await attempt(item.target);
    }
    const projectsById = new Map(
      [...snapshot.projects].reverse().map((project) => [project.id, project]),
    );
    for (const deletion of deletions) {
      if (this.closed) return;
      if (threadById.has(deletion.threadId) || byCheckout.has(deletion.path)) continue;
      const project = projectsById.get(deletion.projectId);
      if (!project?.workspaceRoot || !existsSync(deletion.path)) continue;
      const status = store.get<Receipt>(
        `managed-closeout-status:${environmentId}:${deletion.path}`,
      );
      if (status && Date.now() - status.checkedAt < recheckAfterMs(status)) continue;
      const commits = await this.inspect(project.workspaceRoot, deletion.path, () =>
        deliveryTip(project.workspaceRoot),
      ).catch(() => null);
      if (!commits || !sha(commits.expectedHead) || !sha(commits.deliveredCommit)) continue;
      await attempt(
        {
          projectId: deletion.projectId,
          path: deletion.path,
          branch: deletion.branch,
          threadIds: [deletion.threadId],
          deletedOwner: true,
          ...commits,
        },
        true,
      );
    }
    for (const worker of candidates) {
      if (this.closed) break;
      const thread = threadById.get(worker.threadId);
      const project = worker.projectId ? projectsById.get(worker.projectId) : undefined;
      if (
        thread?.projectId !== worker.projectId ||
        !thread?.worktreePath ||
        !thread.branch ||
        !project?.workspaceRoot
      )
        continue;
      // A project bot integrates and settles its child before we can free that child's checkout.
      if (
        thread.lineage?.parentThreadId?.startsWith("tot-project-bot:") &&
        !thread.settledAt &&
        thread.settledOverride !== "settled"
      )
        continue;
      const path = resolve(thread.worktreePath);
      if (visited.has(path)) continue;
      visited.add(path);
      const owners = byCheckout.get(path)!;
      const pendingReview = "A linked pull request or stack is open or awaiting verification.";
      if (owners.some(workerReviewPending)) {
        const key = `managed-closeout-status:${environmentId}:${path}`;
        if (store.get<Receipt>(key)?.reason !== pendingReview)
          store.set(key, { outcome: "kept", reason: pendingReview, checkedAt: Date.now() });
        continue;
      }
      if (
        owners.some(
          (thread) =>
            thread.status !== "completed" ||
            thread.settledOverride === "active" ||
            thread.pinnedAt ||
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
      // A checkout checked recently waits out its backoff before Git is asked again: inspection
      // fetches the delivery remote, and every inactive checkout was otherwise fetched each minute.
      const status = store.get<Receipt & { target?: Target }>(
        `managed-closeout-status:${environmentId}:${path}`,
      );
      if (
        status &&
        status.reason !== pendingReview &&
        status.reason !== "Owner is active or has pending work." &&
        (status.outcome === "removed" ||
          (Date.now() - status.checkedAt < recheckAfterMs(status) &&
            !(
              awaitingDelivery(status.reason) &&
              // react-doctor-disable-next-line react-doctor/async-await-in-loop
              (await mainMoved(project.workspaceRoot, status.target?.deliveredCommit))
            )))
      )
        continue;
      // Inspect and retire one worktree at a time while shared checkout safety gates can change.
      // react-doctor-disable-next-line react-doctor/async-await-in-loop
      const commits = await this.inspect(project.workspaceRoot, path, () =>
        deliveryTip(project.workspaceRoot),
      ).catch(() => null);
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
      await attempt(target, true);
    }
  }
}
