import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Store } from "../store.ts";
import type { ManagedWorktreeCleanup } from "../shared/managed-worktree-cleanup.ts";
import { cleanupManagedWorktree } from "../managed-worktree-cleanup.ts";
import { defaultBranchTip } from "../merged-worktree-cleanup.ts";
import { workerReviewPending } from "../worker-pull-requests.ts";
import { continuationGate } from "../autonomous-coordination.ts";
import type { T3ChatClient } from "./t3-client.ts";

const exec = promisify(execFile);
const git = (cwd: string, args: string[]) =>
  exec("git", ["--no-optional-locks", "-C", cwd, ...args], { timeout: 5000 });
const head = (cwd: string) =>
  git(cwd, ["rev-parse", "--verify", "HEAD"]).then(({ stdout }) => stdout.trim());

type Offer = {
  id: string;
  sessionId: string;
  environmentId: string;
  originId: string;
  runId: string;
  messageId?: string;
  title: string;
  status: "pending" | "removed" | "kept";
  reason?: string;
  target: ManagedWorktreeCleanup;
};

export class ProjectWorktreeCleanup {
  private answering = new Set<string>();
  private store: Store;
  private rpc: T3ChatClient;
  private changed: () => void;

  constructor(store: Store, rpc: T3ChatClient, changed: () => void) {
    this.store = store;
    this.rpc = rpc;
    this.changed = changed;
  }

  private offers(sessionId: string) {
    return this.store.db
      .prepare(
        "SELECT value FROM settings WHERE key GLOB 'project-worktree-cleanup:*' AND json_extract(value, '$.sessionId') = ?",
      )
      .all(sessionId)
      .map((row) => JSON.parse(String(row.value)) as Offer);
  }

  cards(sessionId: string) {
    return this.offers(sessionId).flatMap(({ id, messageId, title, status, reason }) =>
      messageId ? [{ id, messageId, title, status, reason }] : [],
    );
  }

  attach(sessionId: string, parentThreadId: string, runIds: Set<string>, messageId: string) {
    for (const offer of this.offers(sessionId)) {
      if (
        offer.status === "pending" && !offer.messageId &&
        offer.target.projectBotCleanup?.parentThreadId === parentThreadId &&
        runIds.has(offer.runId)
      )
        this.save({ ...offer, messageId });
    }
  }

  private save(offer: Offer) {
    this.store.set(`project-worktree-cleanup:${offer.id}`, offer);
    this.changed();
    return offer;
  }

  async offer(
    input: Pick<Offer, "sessionId" | "environmentId" | "originId" | "runId"> & {
      projectId: string;
      parentThreadId: string;
      threadId: string;
      integrationThreadId?: string;
      auto?: boolean;
      previousRequest?: boolean;
    },
    assertCurrent: () => void,
  ) {
    const { projectId, parentThreadId, threadId, integrationThreadId } = input;
    if (!(await this.rpc.descriptor()).capabilities?.totProjectBotWorktreeCleanup)
      throw new Error("This Tot backend does not support project worktree cleanup cards.");
    const shell = await this.rpc.shellSnapshot();
    const threads = [...shell.threads, ...shell.archivedThreads];
    const worker = threads.find(
      (thread) => thread.id === threadId && thread.projectId === projectId,
    );
    const project = shell.projects.find((candidate) => candidate.id === projectId);
    const integration = integrationThreadId
      ? threads.find(
          (thread) => thread.id === integrationThreadId && thread.projectId === projectId,
        )
      : undefined;
    if (
      !worker?.worktreePath ||
      !worker.branch ||
      worker.lineage.parentThreadId !== parentThreadId ||
      worker.lineage.relationshipToParent !== "subagent" ||
      !project?.workspaceRoot ||
      (integrationThreadId && !integration)
    )
      throw new Error(
        "Choose your finished worker and the project checkout that received its work.",
      );
    const settled = worker.settledOverride !== "active" &&
      Boolean(worker.settledAt || worker.settledOverride === "settled");
    if (input.previousRequest && !settled)
      throw new Error("The owning request has not settled this worker yet.");
    const path = resolve(worker.worktreePath);
    const cwd = integration?.worktreePath ?? project.workspaceRoot;
    if (resolve(cwd) === path)
      throw new Error("The worker checkout is still the preview checkout.");
    const owners = threads.filter(
      (thread) => thread.worktreePath && resolve(thread.worktreePath) === path,
    );
    if (
      owners.some(
        (thread) =>
          thread.pinnedAt ||
          thread.settledOverride === "active" ||
          thread.status !== "completed" ||
          thread.activeRunId ||
          thread.pendingRuntimeRequest ||
          thread.pendingBackgroundTasks?.length,
      )
    )
      throw new Error("This worktree is pinned or still in use.");
    if (owners.some(workerReviewPending))
      throw new Error("A linked pull request or stack is open or awaiting verification.");
    const [expectedHead, localHead, { stdout: changes }] = await Promise.all([
      head(path),
      head(cwd),
      git(path, ["status", "--porcelain", "--untracked-files=all"]),
    ]);
    if (changes) throw new Error("This worktree still contains local changes.");
    // A squash merge does not preserve ancestry and a user's primary checkout can be behind.
    // The native host independently proves exact delivery and rechecks the live branch on removal.
    const merged = !integration && worker.pullRequests?.some(pr =>
      pr.source !== "stack-dismissed" && pr.snapshot?.state === "merged" &&
      pr.snapshot.headBranch === worker.branch);
    const integrated = await git(cwd, ["merge-base", "--is-ancestor", expectedHead, localHead])
      .then(() => true, () => false);
    if (!integrated && !merged)
      throw new Error("Keep this worktree until its commit is included in the integration checkout.");
    const deliveredCommit = integrated ? localHead : await defaultBranchTip(project.workspaceRoot);
    assertCurrent();
    const { sessionId, environmentId, originId, runId } = input;
    const id = createHash("sha256")
      .update(JSON.stringify([sessionId, environmentId, threadId, path, expectedHead]))
      .digest("hex");
    const previous = this.store.get<Offer>(`project-worktree-cleanup:${id}`);
    if (previous) return { status: previous.status, reason: previous.reason };
    const offer: Offer = {
      id,
      sessionId,
      environmentId,
      originId,
      runId,
      title: worker.title || "Project worker",
      status: "pending",
      target: {
        projectId,
        path,
        branch: worker.branch,
        expectedHead,
        deliveredCommit,
        threadIds: [
          threadId,
          ...owners.filter((thread) => thread.id !== threadId).map((thread) => thread.id),
        ],
        projectBotCleanup: { parentThreadId, integrationThreadId },
      },
    };
    // An automatic attempt is not a user decision. A temporary refusal must be retryable
    // without creating a pending card that blocks the host's delivery sweep.
    if (input.auto ?? (merged || settled)) {
      if (owners.length !== 1) return { status: "deferred" as const, reason: "Another worker shares this checkout." };
      return this.apply(offer, true, assertCurrent, true);
    }
    this.save(offer);
    return { status: offer.status };
  }

  async answer(id: string, sessionId: string, remove: boolean, assertAccess: () => void) {
    const offer = this.store.get<Offer>(`project-worktree-cleanup:${id}`);
    if (!offer || offer.sessionId !== sessionId)
      throw new Error("This worktree cleanup card is unavailable.");
    return this.apply(offer, remove, assertAccess, false);
  }

  private async apply(offer: Offer, remove: boolean, assertAccess: () => void, automatic: boolean) {
    const { id } = offer;
    if (offer.status !== "pending") return { status: offer.status, reason: offer.reason };
    if (this.answering.has(id)) throw new Error("This worktree decision is already being applied.");
    this.answering.add(id);
    try {
      if (
        this.store.get("connection")?.owner !== "tot" ||
        this.rpc.runtime().environmentId !== offer.environmentId
      )
        throw new Error("The project’s Tot backend changed. The worktree was kept.");
      const descriptor = await this.rpc.descriptor();
      if (!descriptor.capabilities?.totProjectBotWorktreeCleanup)
        throw new Error("The project’s Tot backend cannot apply this worktree decision.");
      assertAccess();
      if (!remove) {
        // Pin the owning thread so the existing retention sweep also keeps the checkout.
        await this.rpc.request(
          "orchestration.dispatchCommand",
          {
            type: "thread.pin",
            commandId: randomUUID(),
            threadId: offer.target.threadIds[0]!,
          },
          { mutation: true },
        );
        this.save({ ...offer, status: "kept", reason: undefined });
        return { status: "kept" as const };
      }
      const retained = automatic ? "deferred" as const : "pending" as const;
      const gate = continuationGate(this.store, offer.originId);
      if (gate) return { status: retained, reason: gate };
      const report = await cleanupManagedWorktree(this.store, offer.target);
      const entry = report.entries.find((entry) => entry.path === offer.target.path);
      if (entry?.outcome === "removed") {
        this.save({ ...offer, status: "removed", reason: undefined });
        return { status: "removed" as const };
      }
      const reason = entry?.reason ?? "Tot could not confirm removal.";
      if (!automatic) this.save({ ...offer, reason });
      return { status: retained, reason };
    } finally {
      this.answering.delete(id);
    }
  }
}
