import {
  closeoutSubjects,
  closeoutSource,
  closeoutAttempt,
  environmentClient,
  workerEnvironmentIds,
} from "./shipment-closeout.ts";
import type { ReleaseEvent } from "../native-viewers/src/lib/api.ts";
import type {
  CleanupReceipt,
  CleanupOutcome,
  CleanupOwner,
  CleanupCandidate,
} from "./shared/task-records.ts";
import { errorMessage } from "./shared/json.ts";
import type { T3 } from "./t3.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpath, lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { localWorkerConnection } from "./provider/host-source.ts";
import type { Store } from "./store.ts";
import { cleanupManagedWorktree } from "./managed-worktree-cleanup.ts";

const execute = promisify(execFile);
const stamp = () => new Date().toISOString();
const nextAction =
  "Use a supported path-scoped managed lifecycle that reserves the checkout, verifies delivery, dependencies, files and non-use, and releases eligible idle shared bindings without deleting history. Revalidate this exact receipt before removal, then verify local and remote refs separately.";

export function cleanupReceipt(
  store: Pick<Store, "get">,
  release: Pick<ReleaseEvent, "id">,
): CleanupReceipt {
  return (
    store.get(`shipment-cleanup:${release.id}`) ?? {
      releaseId: release.id,
      required: true,
      status: "pending",
      candidates: [],
      reason: "Required delivery closeout inventory has not been reconciled.",
      nextAction:
        "Reconcile this release with tot_cleanup. Delivery and thread settlement do not complete cleanup.",
    }
  );
}

// Observe cleanup performed by the coordinator or user. This never removes a path or ref.
export async function inspectRemovedCleanupCandidate(
  root: string,
  candidate: CleanupCandidate,
): Promise<boolean> {
  if (resolve(candidate.path) === resolve(root) || !/^refs\/heads\/.+/.test(candidate.branchRef))
    return false;
  try {
    await lstat(candidate.path);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  const git = async (...args: string[]) =>
    (await execute("git", ["-C", root, ...args], { timeout: 15000, maxBuffer: 1024 * 1024 }))
      .stdout;
  const inventory = await git("worktree", "list", "--porcelain", "-z");
  if (
    inventory
      .split("\0")
      .some(
        (field) =>
          field.startsWith("worktree ") && resolve(field.slice(9)) === resolve(candidate.path),
      )
  )
    return false;
  const local = await git("for-each-ref", "--format=%(refname)", candidate.branchRef);
  if (local.trim()) return false;
  // Query the actual remote, not a potentially stale remote-tracking ref.
  return !(await git("ls-remote", "--heads", "origin", candidate.branchRef)).trim();
}

export async function inspectRootCleanupBranch(
  root: string,
  branch: string | null | undefined,
): Promise<boolean> {
  if (branch === undefined) return false;
  const ref = branch ? (branch.startsWith("refs/heads/") ? branch : `refs/heads/${branch}`) : null;
  const remote = (
    await execute(
      "git",
      ["-C", root, "ls-remote", "--symref", "origin", "HEAD", ...(ref ? [ref] : [])],
      {
        timeout: 15000,
      },
    )
  ).stdout;
  if (!remote.split("\n").some((line) => /^ref: refs\/heads\/.+\tHEAD$/.test(line))) return false;
  // A cleared native binding has no branch obligation; an omitted field is unverified.
  if (ref === null) return true;
  if (remote.split("\n").includes(`ref: ${ref}\tHEAD`)) return true;
  if (remote.split("\n").some((line) => line.endsWith(`\t${ref}`))) return false;
  return !(
    await execute("git", ["-C", root, "for-each-ref", "--format=%(refname)", ref], {
      timeout: 15000,
    })
  ).stdout.trim();
}

export async function inspectCleanupCandidate(
  root: string,
  candidate: Pick<CleanupCandidate, "path" | "branchRef"> &
    Partial<Pick<CleanupCandidate, "deliveredCommit">>,
): Promise<CleanupOutcome> {
  const git = async (...args: string[]) =>
    (await execute("git", ["-C", root, ...args], { timeout: 15000, maxBuffer: 64 * 1024 * 1024 }))
      .stdout;
  const inventory = (await git("worktree", "list", "--porcelain", "-z"))
    .split("\0\0")
    .filter(Boolean)
    .map((record) =>
      Object.fromEntries<string | true>(
        record
          .split("\0")
          .filter(Boolean)
          .map((field) => {
            const space = field.indexOf(" ");
            return space < 0 ? [field, true] : [field.slice(0, space), field.slice(space + 1)];
          }),
      ),
    );
  const entry = inventory.find(
    (entry) =>
      typeof entry.worktree === "string" && resolve(entry.worktree) === resolve(candidate.path),
  );
  if (!entry || typeof entry.worktree !== "string")
    return {
      status: "blocked",
      reason:
        "The recorded path is absent from Git inventory. A missing path alone does not verify managed cleanup or release stale bindings.",
      nextAction,
    };
  if (entry.worktree === inventory[0]?.worktree || resolve(candidate.path) === resolve(root))
    return {
      status: "retained",
      reason: "Primary project checkout is protected.",
      nextAction: "Preserve the primary checkout and its default branch.",
    };
  if (entry.locked || entry.prunable)
    return {
      status: "retained",
      reason: "Git reports a locked or prunable worktree.",
      nextAction:
        "Resolve its exact owner or missing-path state without unlocking or pruning it for cleanup.",
    };
  if (
    entry.branch !== candidate.branchRef ||
    typeof entry.HEAD !== "string" ||
    !/^[a-f0-9]{40}$/.test(entry.HEAD)
  )
    return {
      status: "blocked",
      reason: "Branch identity changed or the checkout has no verifiable full HEAD.",
      nextAction,
    };
  const path = await realpath(candidate.path);
  if (path !== resolve(candidate.path))
    return {
      status: "retained",
      reason: "Worktree path is not canonical.",
      nextAction: "Resolve path ownership without following a replacement symlink.",
    };
  const at = async (...args: string[]) =>
    (await execute("git", ["-C", path, ...args], { timeout: 15000, maxBuffer: 64 * 1024 * 1024 }))
      .stdout;
  const [common, expectedCommon, status] = await Promise.all([
    at("rev-parse", "--path-format=absolute", "--git-common-dir"),
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    at(
      "status",
      "--porcelain",
      "-z",
      "--untracked-files=all",
      "--ignored",
      "--ignore-submodules=none",
    ),
  ]);
  if ((await realpath(common.trim())) !== (await realpath(expectedCommon.trim())))
    throw new Error("The cleanup candidate belongs to another repository.");
  if (candidate.deliveredCommit) {
    try {
      await git("merge-base", "--is-ancestor", entry.HEAD, candidate.deliveredCommit);
    } catch {
      return {
        status: "retained",
        head: entry.HEAD,
        reason: "This exact tip is not proven delivered by the recorded shipment commit.",
        nextAction: "Verify delivery of the current tip before any cleanup.",
      };
    }
  }
  const rows = status.split("\0").filter(Boolean),
    ignored = rows.filter((row) => row.startsWith("!! "));
  const ignoredGroups: Record<string, number> = {};
  for (const row of ignored) {
    const name = row.slice(3).split("/")[0];
    ignoredGroups[name] = (ignoredGroups[name] ?? 0) + 1;
  }
  // Names identify artifact candidates, not authority to discard their contents.
  const files = {
    changedOrUntracked: rows.length - ignored.length,
    ignored: ignored.length,
    ignoredGroups,
  };
  return {
    path,
    head: entry.HEAD,
    commonGitDir: common.trim(),
    files,
    status: "blocked",
    reason:
      "Inspection is complete. Removal requires the advertised native path-scoped cleanup lifecycle; inspection alone never removes files or bindings.",
    nextAction,
  };
}

// Audit and retain required work while the connected native lifecycle lacks scoped
// removal. Never substitute a global sweep, raw VCS call or local filesystem delete.
export class ShipmentCleanup {
  store: Store;
  t3: T3;
  notify: (topics?: string[]) => void;
  inspect: typeof inspectCleanupCandidate;
  inspectRemoved: typeof inspectRemovedCleanupCandidate;
  inspectRootBranch: typeof inspectRootCleanupBranch;
  removeManaged: typeof cleanupManagedWorktree;
  inflight = new Map<string, Promise<CleanupReceipt>>();

  constructor(
    store: Store,
    t3: T3,
    notify: (topics?: string[]) => void = () => {},
    {
      inspect = inspectCleanupCandidate,
      inspectRemoved = inspectRemovedCleanupCandidate,
      inspectRootBranch = inspectRootCleanupBranch,
      removeManaged = cleanupManagedWorktree,
    } = {},
  ) {
    this.store = store;
    this.t3 = t3;
    this.notify = notify;
    this.inspect = inspect;
    this.inspectRemoved = inspectRemoved;
    this.inspectRootBranch = inspectRootBranch;
    this.removeManaged = removeManaged;
    this.inflight = new Map();
  }
  register(releaseId: string, scope: CleanupOwner[]) {
    if (this.inflight.has(releaseId))
      throw new Error(
        "Wait for the current exact cleanup reconciliation before changing its scope.",
      );
    const release = closeoutSubjects(this.store).find((release) => release.id === releaseId);
    const environmentId = closeoutSource(this.store, releaseId)?.environmentId;
    if (
      !release ||
      !environmentClient(this.t3, environmentId) ||
      !Array.isArray(scope) ||
      scope.length > 20
    )
      throw new Error(
        "Select bounded exact accepted implementation owners and a verified release in this environment.",
      );
    for (const owner of scope)
      if (
        !this.store
          .get(`workers:${owner.workId}`, [])
          .some(
            (worker) =>
              worker.threadId === owner.threadId &&
              worker.runId === owner.runId &&
              worker.environmentId === environmentId &&
              worker.projectId === release.projectId,
          )
      )
        throw new Error(
          "An implementation owner is not an exact accepted worker of this released project.",
        );
    const old = cleanupReceipt(this.store, release),
      merged = [...(old.scope ?? [])];
    for (const owner of scope)
      if (
        !merged.some(
          (previous) =>
            previous.workId === owner.workId &&
            previous.threadId === owner.threadId &&
            previous.runId === owner.runId,
        )
      )
        merged.push({ workId: owner.workId, threadId: owner.threadId, runId: owner.runId });
    if (merged.length > 20)
      throw new Error("Keep the cleanup receipt scoped to at most 20 exact accepted owners.");
    this.store.set(`shipment-cleanup:${release.id}`, {
      ...old,
      scope: merged,
      status: "pending",
      reason: "Explicit implementation scope awaits fresh native inventory.",
      nextAction: "Reconcile the exact registered owners.",
    });
  }
  enqueue(releaseId: string) {
    const release = closeoutSubjects(this.store).find((release) => release.id === releaseId);
    if (!release) throw new Error("Select an exact recorded closeout.");
    const receipt = cleanupReceipt(this.store, release);
    if (!this.inflight.has(releaseId))
      this.store.set(`shipment-cleanup:${releaseId}`, {
        ...receipt,
        status: "pending",
        checkedAt: undefined,
        reason: "Cleanup verification is queued. Existing owners and gates remain in place.",
      });
    return this.store.get(`shipment-cleanup:${releaseId}`)!;
  }
  async reconcile(releaseId?: string) {
    const environments = workerEnvironmentIds(this.t3);
    const releases = closeoutSubjects(this.store, environments).filter((release) =>
      releaseId ? release.id === releaseId : this.store.get(`shipment-cleanup:${release.id}`),
    );
    const results = [];
    for (const release of releases) {
      const old = cleanupReceipt(this.store, release);
      if (!releaseId && Date.now() - Date.parse(old.checkedAt ?? "") < 300000) continue;
      if (!this.inflight.has(release.id))
        this.inflight.set(
          release.id,
          this.perform(release).finally(() => this.inflight.delete(release.id)),
        );
      // eslint-disable-next-line react-doctor/async-await-in-loop -- release cleanups run one at a time behind the shared inflight guard
      results.push(await this.inflight.get(release.id));
      if (!releaseId) break;
    }
    return results;
  }
  async perform(release: ReleaseEvent) {
    const { store } = this,
      source = closeoutSource(store, release.id),
      environmentId = source?.environmentId;
    // Inventory is read through the computer that ran the release; host files only when it is local.
    const t3 = environmentClient(this.t3, environmentId);
    const old = cleanupReceipt(store, release),
      candidates = structuredClone(old.candidates),
      retained = new Set<string>();
    const save = (patch: Partial<CleanupReceipt>) => {
      const receipt: CleanupReceipt = {
        ...old,
        required: true,
        ...patch,
        candidates,
        checkedAt: stamp(),
      };
      store.set(`shipment-cleanup:${release.id}`, receipt);
      this.notify(["releases", "work"]);
      return receipt;
    };
    if (
      !source ||
      ((release.status !== "shipped" ||
        !("verification" in source) ||
        source.verification !== "github_default_branch_and_package_version") &&
        !closeoutAttempt(store, release.id)) ||
      !t3
    )
      return save({
        status: "blocked",
        reason: "Exact shipment verification or environment ownership is unavailable.",
        nextAction: "Restore the original verified connection and delivery receipt.",
      });
    const project = t3.catalog()?.projects.find((project) => project.id === release.projectId);
    if (!project?.workspaceRoot)
      return save({
        status: "blocked",
        reason: "The authorized project is unavailable.",
        nextAction: "Restore authorized project discovery.",
      });
    try {
      const verified = new Set<string>();
      const absentOwners = new Set<string>();
      const removed = new Set<CleanupCandidate>();
      const workers = store
        .get(`workers:${release.workId}`, [])
        .filter(
          (worker) =>
            worker.projectId === release.projectId && worker.environmentId === environmentId,
        )
        .map((worker) => ({ ...worker, workId: release.workId }));
      for (const owner of old.scope ?? []) {
        const worker = store
          .get(`workers:${owner.workId}`, [])
          .find(
            (worker) =>
              worker.threadId === owner.threadId &&
              worker.runId === owner.runId &&
              worker.projectId === release.projectId &&
              worker.environmentId === environmentId,
          );
        if (!worker)
          throw new Error(
            "A registered implementation owner no longer matches its accepted reference.",
          );
        workers.push({ ...worker, workId: owner.workId });
      }
      if (!workers.length)
        throw new Error("No exact accepted workers are available for cleanup inventory.");
      const ownership = () =>
        JSON.stringify([
          workers.map((worker) => [
            store.get(`workers:${worker.workId}`),
            store.get(`stop:${worker.workId}`),
            store.get(`stopped-run:${worker.runId}`),
          ]),
          store.get("ordered-work"),
          closeoutSource(store, release.id),
          store.get(`task-cleanup-owner:${release.id}`),
        ]);
      const before = ownership();
      for (const worker of workers) {
        const page = await t3.call("t3_thread_read", {
          threadId: worker.threadId,
          limit: 1,
          runLimit: 50,
          maxCharsPerItem: 1,
        });
        if (page.thread.threadId !== worker.threadId || page.thread.projectId !== release.projectId)
          throw new Error("Native cleanup inventory returned a different thread or project.");
        if (!worker.runId) throw new Error("The accepted worker has no verified run.");
        const thread = page.thread;
        if (thread.worktreePath === undefined)
          throw new Error("Native thread inspection omitted the worktree binding.");
        const [pending, queued] = await Promise.all([
          t3.call("t3_pending_request_list", { threadId: worker.threadId }),
          t3.call("t3_queue_list", { threadId: worker.threadId, limit: 1 }),
        ]);
        const accepted = page.recentRuns?.find((run) => run.runId === worker.runId);
        const latest = page.recentRuns?.find((run) => run.runId === thread.latestRunId);
        const terminal = (status: string | undefined) =>
          ["completed", "failed", "interrupted"].includes(status ?? "");
        const idle =
          !thread.activeRunId &&
          thread.pendingRequestCount === 0 &&
          terminal(accepted?.status) &&
          terminal(latest?.status) &&
          accepted &&
          latest &&
          (accepted.runId === latest.runId ||
            (Number.isSafeInteger(accepted.ordinal) &&
              Number.isSafeInteger(latest.ordinal) &&
              latest.ordinal > accepted.ordinal)) &&
          Array.isArray(pending.requestIds) &&
          !pending.requestIds.length &&
          Array.isArray(queued.items) &&
          !queued.items.length &&
          queued.nextCursor == null &&
          !store.get(`stop:${worker.workId}`) &&
          !store.get(`stopped-run:${worker.runId}`) &&
          !store
            .get("ordered-work")
            ?.items?.some(
              (item) =>
                item.workId === worker.workId &&
                ["deferred", "stopped", "check"].includes(item.gate),
            );
        if (idle)
          absentOwners.add(
            JSON.stringify([
              worker.workId,
              worker.threadId,
              worker.runId,
              thread.worktreePath,
              thread.branch?.replace(/^refs\/heads\//, ""),
            ]),
          );
        const completedIdle =
          idle && accepted?.status === "completed" && latest?.status === "completed";
        if (completedIdle) verified.add(`${worker.workId}:${worker.threadId}:${worker.runId}`);
        if (!thread.worktreePath) {
          if (
            !completedIdle ||
            !localWorkerConnection(t3.connection()) ||
            !(await this.inspectRootBranch(project.workspaceRoot, thread.branch))
          )
            throw new Error(
              "Root-checkout cleanup still has an active owner or unverified branch refs.",
            );
          continue;
        }
        const branchRef = thread.branch?.startsWith("refs/heads/")
          ? thread.branch
          : thread.branch && `refs/heads/${thread.branch}`;
        if (!branchRef) throw new Error("Native worktree binding has no exact branch ref.");
        let candidate = candidates.find(
          (candidate) =>
            candidate.path === thread.worktreePath && candidate.branchRef === branchRef,
        );
        if (!candidate) {
          candidate = {
            path: thread.worktreePath,
            branchRef,
            deliveredCommit: release.commit,
            owners: [],
            worktree: { status: "pending" },
            localBranch: {
              status: "retained",
              reason: "Retain refs until supported worktree removal is verified.",
            },
            remoteBranch: {
              status: "blocked",
              reason:
                "Remote ref deletion requires separate exact merged-head and dependency verification.",
            },
          };
          candidates.push(candidate);
        }
        candidate.deliveredCommit = release.commit;
        if (
          !candidate.owners.some(
            (owner) => owner.threadId === worker.threadId && owner.runId === worker.runId,
          )
        )
          candidate.owners.push({
            workId: worker.workId,
            threadId: worker.threadId,
            runId: worker.runId,
            ...(worker.taskId ? { taskId: worker.taskId } : {}),
          });
        if (!completedIdle) {
          retained.add(candidate.path);
          candidate.worktree = {
            status: "retained",
            reason: "The exact accepted owner has active, pending, newer or unfinished work.",
            nextAction:
              "Wait for its existing owner to finish. Do not interrupt, archive or detach it for cleanup.",
          };
          continue;
        }
        if (retained.has(candidate.path)) continue;
        if (!localWorkerConnection(t3.connection())) {
          candidate.worktree = {
            status: "blocked",
            reason: "This T3 checkout is remote and cannot be inspected from the Tot host.",
            nextAction,
          };
          continue;
        }
        const observed = await this.inspect(project.workspaceRoot, candidate);
        if (candidate.observedHead && observed.head && candidate.observedHead !== observed.head)
          candidate.worktree = {
            status: "retained",
            reason:
              "The candidate gained or changed commits after its cleanup receipt was recorded.",
            nextAction: "Obtain fresh delivery and ownership proof for the changed tip.",
          };
        else {
          candidate.observedHead ??= observed.head;
          candidate.worktree = observed;
        }
      }
      for (const candidate of candidates) {
        if (ownership() !== before)
          throw new Error("Cleanup ownership changed before native removal.");
        if (
          t3.connection()?.owner === "tot" &&
          environmentId === store.get("chat-t3-runtime")?.environmentId &&
          !retained.has(candidate.path) &&
          candidate.observedHead &&
          candidate.owners.length &&
          candidate.owners.every((owner) =>
            verified.has(`${owner.workId}:${owner.threadId}:${owner.runId}`),
          )
        ) {
          // Worktree removal changes shared repository state and must finish before another removal.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          const result = await this.removeManaged(store, {
            projectId: release.projectId,
            path: candidate.path,
            branch: candidate.branchRef.replace(/^refs\/heads\//, ""),
            expectedHead: candidate.observedHead,
            deliveredCommit: release.commit,
            threadIds: candidate.owners.map((owner) => owner.threadId),
          });
          const entry = result.entries.find((entry) => entry.path === candidate.path);
          candidate.worktree = {
            status: entry?.outcome === "removed" ? "completed" : "retained",
            reason: entry?.reason ?? "Native cleanup returned no exact checkout result.",
            nextAction,
          };
          if (entry?.outcome === "removed")
            candidate.localBranch = {
              status: "completed",
              reason: "Removed by the guarded native closeout.",
            };
        }
        if (
          !candidate.owners.length ||
          !candidate.owners.every((owner) =>
            absentOwners.has(
              JSON.stringify([
                owner.workId,
                owner.threadId,
                owner.runId,
                candidate.path,
                candidate.branchRef.replace(/^refs\/heads\//, ""),
              ]),
            ),
          ) ||
          !localWorkerConnection(t3.connection())
        )
          continue;
        if (await this.inspectRemoved(project.workspaceRoot, candidate)) {
          const absent = {
            status: "completed",
            reason:
              "Verified absent from the filesystem, Git worktree inventory and exact local and remote branch refs.",
          };
          candidate.worktree = absent;
          candidate.localBranch = absent;
          candidate.remoteBranch = absent;
          removed.add(candidate);
        }
      }
      if (t3.connection()?.environmentId !== environmentId || ownership() !== before)
        throw new Error("The worker environment or ownership changed during cleanup inspection.");
      if (
        (verified.size || absentOwners.size) &&
        candidates.every(
          (candidate) =>
            removed.has(candidate) &&
            [candidate.worktree, candidate.localBranch, candidate.remoteBranch].every(
              (part) => part.status === "completed",
            ),
        )
      )
        return save({
          status: "completed",
          inventoryComplete: true,
          reason:
            "Verified coordinator-performed cleanup of every scoped candidate; held and unrelated work is preserved.",
          nextAction: "No remaining cleanup for these exact candidates.",
        });
      return save({
        status: "blocked",
        reason:
          "Cleanup remains required. The exact checkout bindings and remaining refs have not been safely released. Delivery and settlement are recorded separately.",
        nextAction,
        inventoryComplete: true,
      });
    } catch (error) {
      return save({
        status: "blocked",
        reason: errorMessage(error),
        nextAction:
          "Restore the exact native inspection capability and reconcile this release. Do not delete from a partial inventory.",
        inventoryComplete: false,
      });
    }
  }
}
