// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - Tot cleanup handoff receipts are hashed and stored as plain JSON shared with the Tot host.
import { createHash } from "node:crypto";
import { rmdir } from "node:fs/promises";
import {
  GitCommandError,
  OrchestrationV2AppThreadJson,
  OrchestrationV2ProviderSessionJson,
  CommandId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  OrchestrationV2ThreadShell,
  ProjectId,
  ServerSettings,
  ServerSettingsError,
  TerminalSummary,
  WorktreeCleanupRules,
  StorageCleanupReport,
  StorageCleanupReportEntry,
  ManagedWorktreeCleanup,
} from "@t3tools/contracts";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Layer from "effect/Layer";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import type { PlatformError } from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ServerConfig from "./config.ts";
import * as GitManager from "./git/GitManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import { threadHasQueuedTurnStart } from "./orchestration-v2/ThreadSettlementService.ts";
import { forkParked } from "./serverActivation.ts";
import * as Settings from "./serverSettings.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { isFilesystemRoot, managedWorktreesDirectories } from "./worktreesDirectory.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import { withWorkspaceLease } from "./workspace/workspaceLease.ts";
import { githubOrigin, readManagedWorktreeOwner as readManagedWorktreeOwnerEffect } from "./workspace/managedWorktreeOwner.ts";
import { githubBranchInUse } from "./workspace/managedBranchGuards.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";

const decodeCleanupThread = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2AppThreadJson),
);
const decodeCleanupSession = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ProviderSessionJson),
);

const DAY_MS = 86_400_000;
// After a settle, the project's settle script needs time to open its
// terminal, which then protects the worktree.
const SETTLE_SCRIPT_GRACE_MS = 60_000;
// Worktree creation can precede its thread row, including review-guide checkouts.
const ORPHAN_WORKTREE_GRACE_MS = 60 * 60 * 1_000;

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const REPORT_ENTRY_LIMIT = 200;
/** Ignored folders that only hold installed dependencies, generated hooks or build output. */
const REGENERABLE_IGNORED = new Set([
  "node_modules", ".vite-hooks", ".vite", ".turbo", ".next", ".nuxt", ".svelte-kit",
  ".parcel-cache", ".cache", "dist", "out", "build", "coverage", "__pycache__", ".pytest_cache",
]);
export const regenerableIgnoredPath = (path: string) =>
  path.replace(/\/$/, "").split("/").some((part) => REGENERABLE_IGNORED.has(part)) ||
  path.endsWith('.tsbuildinfo');
const isGitCommandError = Schema.is(GitCommandError);

function cleanupFailureReason(error: { readonly message: string }) {
  return isGitCommandError(error)
    ? `${error.command}: ${error.detail.split(/\r?\n/)[0]}${error.reason ? ` (${error.reason})` : ""}`
    : (error.message.split(/\r?\n/)[0] ?? error.message);
}

const worktreeCleanupEnabled = (rules: WorktreeCleanupRules) =>
  rules.worktreeAfterDays !== null ||
  rules.worktreeSettledAfterDays !== null ||
  rules.worktreeOnMerge ||
  rules.worktreeOnDelete ||
  rules.worktreeUnchanged;

function anyWorktreePolicy(
  settings: ServerSettings,
  predicate: (rules: WorktreeCleanupRules) => boolean,
): boolean {
  return (
    predicate(resolveWorktreeCleanup(settings, null)) ||
    Object.keys(settings.projectSettingsOverrides).some((projectId) =>
      predicate(resolveWorktreeCleanup(settings, projectId as ProjectId)),
    )
  );
}

function sameProjectWorktreePolicies(left: ServerSettings, right: ServerSettings): boolean {
  return [
    ...new Set([
      ...Object.keys(left.projectSettingsOverrides),
      ...Object.keys(right.projectSettingsOverrides),
    ]),
  ].every((projectId) =>
    Equal.equals(
      left.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
      right.projectSettingsOverrides[projectId as ProjectId]?.worktreeCleanup,
    ),
  );
}

export function storageCleanupThreadIdle(thread: OrchestrationV2ThreadShell, now: number): boolean {
  return (
    thread.worktreePath !== null &&
    thread.activeRunId === null &&
    (thread.status === "idle" ||
      thread.status === "completed" ||
      thread.status === "interrupted" ||
      thread.status === "failed" ||
      thread.status === "cancelled" ||
      thread.status === "rolled_back") &&
    (thread.pendingBackgroundTasks?.length ?? 0) === 0 &&
    thread.pendingRuntimeRequest === null &&
    !threadHasQueuedTurnStart(thread, now)
  );
}

/** PR metadata refreshes must not reset the inactivity clock. */
export function storageCleanupActivityAt(thread: OrchestrationV2ThreadShell): number {
  return Math.max(
    ...[
      thread.createdAt,
      thread.latestUserMessageAt,
      thread.latestRunRequestedAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].flatMap((value) => (value == null ? [] : [DateTime.toEpochMillis(value)])),
  );
}

/** Only a complete subagent chain within this worktree shares ownership. */
function worktreeOwner(threads: ReadonlyArray<OrchestrationV2ThreadShell>) {
  if (threads.length === 1) return threads[0];
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const tops = threads.filter((thread) => !byId.has(thread.lineage.parentThreadId!));
  if (tops.length !== 1) return undefined;
  const owner = tops[0]!;
  for (const thread of threads) {
    let current = thread;
    const seen = new Set<string>();
    while (current.id !== owner.id) {
      if (
        seen.has(current.id) ||
        current.lineage.relationshipToParent !== "subagent" ||
        current.lineage.rootThreadId !== owner.lineage.rootThreadId
      )
        return undefined;
      seen.add(current.id);
      const parent = byId.get(current.lineage.parentThreadId!);
      if (parent === undefined) return undefined;
      current = parent;
    }
  }
  return owner;
}

export class StorageCleanup extends Context.Service<
  StorageCleanup,
  {
    readonly runNow: Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly runWorktree: (target: ManagedWorktreeCleanup) => Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    /** The regular retention rules, applied only to one project's managed worktrees. */
    readonly runProject: (projectId: ProjectId, review?: { preview: boolean; paths: readonly string[] }) => Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly latestReport: Effect.Effect<StorageCleanupReport | null>;
    readonly reports: Stream.Stream<StorageCleanupReport | null>;
    readonly drain: Effect.Effect<void>;
  }
>()("t3/storageCleanup") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settingsService = yield* Settings.ServerSettingsService;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const sql = yield* SqlClient.SqlClient;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const gitManager = yield* GitManager.GitManager;
  const terminals = yield* TerminalManager.TerminalManager;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readManagedWorktreeOwner = (...args: Parameters<typeof readManagedWorktreeOwnerEffect>) =>
    readManagedWorktreeOwnerEffect(...args).pipe(Effect.provideService(FileSystem.FileSystem, fs), Effect.provideService(Path.Path, path));
  const liveTerminals = new Map<string, Map<string, TerminalSummary>>();
  const orphanSizes = new Map<string, number | null>();
  const noteTerminal = (terminal: TerminalSummary) => {
    const threadTerminals =
      liveTerminals.get(terminal.threadId) ?? new Map<string, TerminalSummary>();
    threadTerminals.set(terminal.terminalId, terminal);
    liveTerminals.set(terminal.threadId, threadTerminals);
  };

  const isWindows = yield* HostProcess.isWindows;
  const pathKey = (target: string) => {
    const resolved = path.resolve(target);
    return isWindows ? resolved.toLowerCase() : resolved;
  };
  const inside = (root: string, target: string) => {
    const relative = path.relative(pathKey(root), pathKey(target));
    return (
      relative !== "" &&
      relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    );
  };
  const hasTerminal = (worktreePath: string) =>
    [...liveTerminals.values()]
      .flatMap((entries) => [...entries.values()])
      .some((terminal) => {
        if (terminal.status !== "starting" && terminal.status !== "running") return false;
        const cwd = path.resolve(terminal.cwd);
        return (
          (terminal.worktreePath !== null &&
            path.resolve(terminal.worktreePath) === worktreePath) ||
          cwd === worktreePath ||
          inside(worktreePath, cwd)
        );
      });

  const measureWorktree = (worktreePath: string) =>
    Effect.gen(function* () {
      const root = yield* fs.realPath(worktreePath);
      const pending = [root];
      let entries = 1;
      let bytes = 0;
      while (pending.length > 0) {
        const target = pending.pop()!;
        // Effect's stat follows links. Probe with readLink first to get lstat
        // semantics, including skipping dangling links and directory links.
        const isLink = yield* fs.readLink(target).pipe(
          Effect.as(true),
          Effect.catchIf(
            (error) =>
              error.cause instanceof Error &&
              "code" in error.cause &&
              error.cause.code === "EINVAL",
            () => Effect.succeed(false),
          ),
        );
        if (isLink) continue;
        if ((yield* fs.realPath(target)) !== target) return null;
        const stat = yield* fs.stat(target);
        if (stat.type === "File") bytes += Number(stat.size);
        else if (stat.type === "Directory") {
          const names = yield* fs.readDirectory(target);
          entries += names.length;
          if (entries > 2_000_000) return null;
          for (const name of names) {
            const child = path.join(target, name);
            if (!inside(root, child)) return null;
            pending.push(child);
          }
        }
      }
      return bytes;
    }).pipe(
      Effect.timeout("30 seconds"),
      Effect.orElseSucceed(() => null),
    );

  // The snapshot takes seconds on large databases, so it runs on the reader
  // worker instead of the event loop.
  const readThreads = Effect.fn("StorageCleanup.readThreads")(function* (includeArchived = false) {
    const { threads } = yield* projections
      .getShellSnapshot({ location: "active" })
      .pipe(NodeSqliteClient.readOnly);
    const projects = yield* projectStore.listShells();
    const archived = includeArchived ? (yield* projections.getShellSnapshot({ location: "archive" }).pipe(NodeSqliteClient.readOnly)).threads : [];
    return { projects, threads: [...threads, ...archived] };
  });

  const containsProjectRoot = Effect.fn("StorageCleanup.containsProjectRoot")(function* (
    worktreePath: string,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
  ) {
    for (const project of projects) {
      const projectPath = path.resolve(project.workspaceRoot);
      if (pathKey(projectPath) === pathKey(worktreePath) || inside(worktreePath, projectPath))
        return true;
      const realPath = yield* fs
        .realPath(projectPath)
        .pipe(Effect.orElseSucceed(() => projectPath));
      if (pathKey(realPath) === pathKey(worktreePath) || inside(worktreePath, realPath))
        return true;
    }
    return false;
  });

  const reportOrphanWorktrees = Effect.fn("StorageCleanup.reportOrphanWorktrees")(function* (
    roots: ReadonlyArray<string>,
    projects: ReadonlyArray<{ readonly workspaceRoot: string }>,
    entries: StorageCleanupReportEntry[],
  ) {
    // Include deleted and archived threads, even those without a branch or project.
    const rows = yield* sql<{ worktreePath: string }>`
      SELECT DISTINCT json_extract(payload_json, '$.worktreePath') AS "worktreePath"
      FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.worktreePath') IS NOT NULL
    `.pipe(NodeSqliteClient.readOnly);
    const referenced = new Set<string>();
    for (const row of rows) {
      const resolved = path.resolve(row.worktreePath);
      referenced.add(pathKey(resolved));
      referenced.add(
        pathKey(yield* fs.realPath(resolved).pipe(Effect.orElseSucceed(() => resolved))),
      );
    }
    const referencedAncestors = new Set<string>();
    for (let ancestor of referenced) {
      while (roots.some((root) => inside(root, ancestor))) {
        ancestor = pathKey(path.dirname(ancestor));
        referencedAncestors.add(ancestor);
      }
    }
    const projectRoots = (yield* Effect.forEach(
      yield* Effect.filter(projects, (project) =>
        fs.exists(path.resolve(project.workspaceRoot)).pipe(Effect.orElseSucceed(() => true)),
      ),
      (project) => {
        const resolved = path.resolve(project.workspaceRoot);
        return fs.realPath(resolved).pipe(
          Effect.orElseSucceed(() => resolved),
          Effect.map((realPath) => [resolved, realPath]),
        );
      },
    )).flat();
    const inProject = (target: string, managedRoot: string) =>
      projectRoots.some(
        (root) =>
          !inside(root, managedRoot) && (pathKey(root) === pathKey(target) || inside(root, target)),
      );
    const directories = Effect.fnUntraced(function* (parent: string, managedRoot: string) {
      if (inProject(parent, managedRoot)) return [];
      const result: string[] = [];
      for (const name of yield* fs.readDirectory(parent).pipe(Effect.orElseSucceed(() => []))) {
        const target = path.join(parent, name);
        if (!inside(parent, target) || inProject(target, managedRoot)) continue;
        const directory = yield* Effect.gen(function* () {
          if (pathKey(yield* fs.realPath(target)) !== pathKey(target)) return false;
          return (yield* fs.stat(target)).type === "Directory";
        }).pipe(Effect.orElseSucceed(() => false));
        if (directory) result.push(target);
      }
      return result;
    });
    // Let the first walk reach its own limit so unmeasurable folders get cached.
    // Later walks share the remaining sweep budget.
    // Unmeasured folders still appear with an unknown size.
    const now = yield* Clock.currentTimeMillis;
    const measurementDeadline = now + 30_000;
    let firstMeasurement = true;
    const reported = new Set<string>();
    const report = Effect.fnUntraced(
      function* (worktreePath: string) {
        const key = pathKey(worktreePath);
        if (
          reported.has(key) ||
          referenced.has(key) ||
          referencedAncestors.has(key) ||
          projectRoots.some((root) => pathKey(root) === key || inside(worktreePath, root))
        )
          return;
        const modified = Option.getOrNull((yield* fs.stat(worktreePath)).mtime);
        if (modified !== null && modified.getTime() > now - ORPHAN_WORKTREE_GRACE_MS) return;
        const gitPath = path.join(worktreePath, ".git");
        const linked = (yield* fs.exists(gitPath)) && (yield* fs.stat(gitPath)).type === "File";
        reported.add(key);
        const remaining = measurementDeadline - (yield* Clock.currentTimeMillis);
        if (!orphanSizes.has(key) && (firstMeasurement || remaining > 0)) {
          const measured = yield* measureWorktree(worktreePath).pipe(
            firstMeasurement ? Effect.map(Option.some) : Effect.timeoutOption(remaining),
          );
          firstMeasurement = false;
          if (Option.isSome(measured)) orphanSizes.set(key, measured.value);
        }
        const bytes = orphanSizes.get(key) ?? null;
        entries.push({
          kind: "worktree",
          outcome: "kept",
          reason: linked
            ? "No thread uses this worktree"
            : "No thread uses this folder, and it isn't a git worktree",
          path: worktreePath,
          threadId: null,
          threadTitle: null,
          bytes,
          files: null,
        });
      },
      Effect.orElseSucceed(() => undefined),
    );
    for (const root of roots) {
      // Worktrees can be <root>/<repository>/<branch> or explicitly <root>/<name>.
      for (const projectDirectory of yield* directories(root, root)) {
        yield* Effect.gen(function* () {
          if (referenced.has(pathKey(projectDirectory))) return;
          const gitPath = path.join(projectDirectory, ".git");
          if (yield* fs.exists(gitPath)) {
            if ((yield* fs.stat(gitPath)).type === "File") yield* report(projectDirectory);
            return;
          }
          for (const worktreePath of yield* directories(projectDirectory, root)) {
            yield* report(worktreePath);
          }
        }).pipe(Effect.orElseSucceed(() => undefined));
      }
    }
    for (const key of orphanSizes.keys()) {
      if (!reported.has(key)) orphanSizes.delete(key);
    }
  });

  const checkedOutBranch = Effect.fn("StorageCleanup.checkedOutBranch")(function* (cwd: string) {
    const failure = (detail: string) =>
      new GitCommandError({
        operation: "StorageCleanup.checkedOutBranch",
        command: "git",
        cwd,
        detail,
      });
    // Null when cwd is not a repository, or is gone. Git's own messages are
    // matched, so they must not be translated.
    const read = Effect.fnUntraced(function* (args: string[], allowedExitCode?: number) {
      const result = yield* git
        .execute({
          operation: "StorageCleanup.checkedOutBranch",
          cwd,
          args,
          env: { LC_ALL: "C" },
          allowNonZeroExit: true,
        })
        .pipe(
          Effect.catch((error) =>
            Effect.flatMap(fs.exists(cwd), (exists) =>
              exists ? Effect.fail(error) : Effect.succeed(null),
            ),
          ),
        );
      if (result === null) return null;
      if (result.exitCode === 0 || result.exitCode === allowedExitCode) return result;
      // Git 2.56 reports a broken worktree link as an invalid gitfile, not as a missing repository.
      const stderr = result.stderr.toLowerCase();
      if (
        stderr.includes("not a git repository") ||
        stderr.includes("does not point to a valid repository")
      )
        return null;
      return yield* failure(
        result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
      );
    });
    const index = yield* read(["rev-parse", "--git-path", "index"]);
    if (index === null) return null;
    if (yield* fs.exists(`${path.resolve(cwd, index.stdout.trim())}.lock`))
      return yield* failure(
        "Git index is locked. Status will resume when the index lock is removed.",
      );
    // Exits 1 for a detached HEAD. Reads the full ref name, which is never
    // shortened to "heads/<branch>" when a tag shares the branch name.
    const head = yield* read(["symbolic-ref", "--quiet", "HEAD"], 1);
    if (head === null) return null;
    const ref = head.exitCode === 0 ? head.stdout.trim() : "";
    const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length).trim() : null;
    return name?.startsWith("(") ? null : name;
  });

  const localChangesReason = Effect.fn("StorageCleanup.localChangesReason")(function* (cwd: string) {
    const state = yield* git.execute({
      operation: "StorageCleanup.operationState",
      cwd,
      args: ["rev-parse", "--absolute-git-dir"],
    });
    // Git can leave REBASE_HEAD after a successful rebase. The rebase directories track the operation.
    for (const name of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD",
      "rebase-apply", "rebase-merge", "sequencer", "BISECT_START", "index.lock"]) {
      if (yield* fs.exists(path.join(state.stdout.trim(), name))) return "Git operation in progress";
    }
    const index = yield* git.execute({
      operation: "StorageCleanup.indexFlags",
      cwd,
      args: ["ls-files", "-v", "-z"],
      maxOutputBytes: 8 * 1024 * 1024,
    });
    if (index.stdoutTruncated || /(?:^|\0)[a-zS] /.test(index.stdout))
      return "Git index flags can hide local changes";
    const status = yield* git.execute({
      operation: "StorageCleanup.localChanges",
      cwd,
      args: ["status", "--porcelain=v1", "-z", "--ignore-submodules=none",
        "--untracked-files=all", "--ignored=matching"],
      maxOutputBytes: 64 * 1024,
    });
    if (status.stdoutTruncated) return "local files exceed the inspection limit";
    const entries = status.stdout.split("\0").filter(Boolean);
    if (!entries.length) return null;
    if (!entries.every((entry) => entry.startsWith("!! "))) return "has uncommitted changes";
    // Installed dependencies and build output are recreated by the project's own commands, so they
    // never hold the only copy of anything. Any other ignored file (an .env, notes) keeps the checkout.
    return entries.every((entry) => regenerableIgnoredPath(entry.slice(3))) ? null : "has ignored local files";
  });

  const blocksRemoval = (reason: string | null, discard: boolean | undefined): reason is string =>
    reason !== null && (!discard || reason === "Git operation in progress" ||
      reason === "Git index flags can hide local changes" || reason === "local files exceed the inspection limit");

  const retiringBranchBlocked = Effect.fn("StorageCleanup.branchReferences")(function* (
    cwd: string, remote: string, branch: string, expectedDefault: string,
  ) {
    const config = yield* git.execute({ operation: "StorageCleanup.branchDepends", cwd,
      args: ["config", "--get-regexp", "^branch\\..*\\.(gh-merge-base|merge)$"],
      allowNonZeroExit: true,
    });
    if (config.stdoutTruncated || config.exitCode > 1) return "local branch dependencies are unavailable";
    if (config.stdout.split("\n").some((line) => {
      const space = line.indexOf(" ");
      const key = line.slice(0, space);
      const target = line.slice(space + 1);
      return key !== `branch.${branch}.gh-merge-base` && key !== `branch.${branch}.merge` &&
        (target === branch || target === `refs/heads/${branch}`);
    })) return "another local branch refers to this branch";

    const fetch = yield* git.execute({ operation: "StorageCleanup.fetchUrl", cwd,
      args: ["remote", "get-url", remote],
    });
    const push = yield* git.execute({ operation: "StorageCleanup.pushUrl", cwd,
      args: ["remote", "get-url", "--push", "--all", remote],
    });
    const advertised = yield* git.execute({ operation: "StorageCleanup.liveRemote", cwd,
      args: ["ls-remote", "--symref", remote, "HEAD", `refs/heads/${branch}`],
      timeoutMs: 15_000,
    });
    const defaultBranch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertised.stdout)?.[1];
    if (!defaultBranch || defaultBranch !== expectedDefault || branch === defaultBranch || /^(?:(?:main|master)$|release(?:[/-]v?\d|$))/i.test(branch))
      return "default or release branch is protected";
    const repo = githubOrigin(fetch.stdout.trim());
    if (repo && repo === githubOrigin(push.stdout.trim())) {
      const remoteExists = advertised.stdout.split("\n").some((line) => line.endsWith(`\trefs/heads/${branch}`));
      return yield* Effect.tryPromise({
        try: () => githubBranchInUse(cwd, repo, branch, remoteExists),
        catch: () => new GitCommandError({ operation: "StorageCleanup.branchReferences", cwd,
          command: "gh", detail: "Branch protection or open PR references could not be verified" }),
      });
    }
    // A local bare remote has Git refs but no forge-side protections or PRs.
    return path.isAbsolute(fetch.stdout.trim()) && fetch.stdout.trim() === push.stdout.trim()
      ? null : "remote protections and open pull requests could not be verified";
  });

  const cleanupGit = Effect.fn("StorageCleanup.cleanupGit")(function* (
    cwd: string,
    args: string[],
    command: string,
  ) {
    const result = yield* git.execute({
      operation: "StorageCleanup.cleanupGit",
      cwd,
      args,
      allowNonZeroExit: true,
      timeoutMs: 300_000,
    });
    if (result.exitCode !== 0)
      return yield* Effect.fail(
        new GitCommandError({
          operation: "StorageCleanup.cleanupGit",
          command,
          cwd,
          detail: result.stderr.trim().split(/\r?\n/)[0]?.slice(0, 1000) || "command failed",
        }),
      );
  });

  const removeEmptyQuarantine = (directory: string) =>
    Effect.tryPromise(() => rmdir(directory)).pipe(Effect.ignore);

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
    entries: StorageCleanupReportEntry[],
    target?: ManagedWorktreeCleanup,
    scopeProjectId?: ProjectId,
    review?: { preview: boolean; paths: readonly string[] },
  ) {
    if (!target && !review && !anyWorktreePolicy(serverSettings, worktreeCleanupEnabled)) return;
    const projectBotCleanup = target?.projectBotCleanup;
    const journalPath =
      target &&
      path.join(
        config.stateDir,
        "managed-closeouts",
        `${createHash("sha256").update(JSON.stringify(target)).digest("hex")}.json`,
      );
    type Journal = { target: ManagedWorktreeCleanup; workspaceRoot: string; commonDir: string;
      proofVersion: 1; quarantinePath?: string; ownedRemoteRepository?: string; branchDeleted?: boolean;
      retainedBranch?: string };
    const removedReason = (saved: Journal) => saved.retainedBranch
      ? "Delivered checkout closed out. Both branch refs and the project checkout were preserved."
      : "Delivered checkout closed out. Project checkout left as is.";
    const saveJournal = (value: Journal) => Effect.gen(function* () {
      const temporary = `${journalPath}.next`;
      yield* fs.makeDirectory(path.dirname(journalPath!), { recursive: true });
      yield* fs.writeFileString(temporary, JSON.stringify(value));
      yield* fs.rename(temporary, journalPath!);
    });
    const restoreQuarantine = Effect.fnUntraced(function* (saved: Journal) {
      const quarantine = saved.quarantinePath;
      if (!quarantine || !(yield* fs.exists(quarantine))) return null;
      const original = saved.target.path;
      if (yield* fs.exists(original)) return `local files retained in ${quarantine}; original path is occupied`;
      const read = (args: string[]) => git.execute({
        operation: "StorageCleanup.quarantine", cwd: quarantine, args,
      }).pipe(Effect.map(result => result.stdout.trim()));
      const owner = yield* readManagedWorktreeOwner(read);
      if (owner?.branch !== saved.target.branch || owner.projectId !== saved.target.projectId ||
          owner.threadId !== saved.target.threadIds[0] ||
          (yield* read(["rev-parse", "--path-format=absolute", "--git-common-dir"])) !== saved.commonDir)
        return `local files retained in ${quarantine}; checkout identity changed`;
      yield* cleanupGit(saved.workspaceRoot, ["worktree", "move", "--", quarantine, original], "git worktree move");
      yield* removeEmptyQuarantine(path.dirname(quarantine));
      return null;
    });
    const readGit = (cwd: string, args: string[]) => git.execute({
      operation: "StorageCleanup.verifyCheckout", cwd, args,
    }).pipe(Effect.map(result => result.stdout.trim()));
    const common = (cwd: string) => readGit(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    // Local refs belong to a Git common directory. Different projects can use the
    // same branch name, and two registrations can point at the same repository.
    const anotherOwner = Effect.fnUntraced(function* (
      snapshot: { threads: readonly OrchestrationV2ThreadShell[]; projects: readonly { id: string; workspaceRoot: string }[] },
      checkout: ManagedWorktreeCleanup, commonDir: string, branches: readonly string[],
    ) {
      for (const owner of snapshot.threads) {
        if (checkout.threadIds.includes(owner.id)) continue;
        if (owner.worktreePath === checkout.path) return true;
        if (!owner.branch || !branches.includes(owner.branch)) continue;
        if (owner.projectId === checkout.projectId) return true;
        const root = snapshot.projects.find(project => project.id === owner.projectId)?.workspaceRoot;
        if (!root) return true;
        for (const cwd of new Set([root, owner.worktreePath].filter((dir): dir is string => Boolean(dir)))) {
          const other = yield* common(cwd).pipe(Effect.flatMap(dir => fs.realPath(dir)), Effect.orElseSucceed(() => null));
          if (!other || pathKey(other) === pathKey(yield* fs.realPath(commonDir))) return true;
        }
      }
      return false;
    });
    const finalize = Effect.fnUntraced(function* (workspaceRoot: string, commonDir: string) {
      if (!target) return "missing exact closeout target";
      const saved = JSON.parse(yield* fs.readFileString(journalPath!)) as Journal;
      if (saved.proofVersion !== 1) return "closeout has no verified ownership receipt";
      const repository = yield* git.execute({
        operation: "StorageCleanup.repository",
        cwd: workspaceRoot,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      });
      if (repository.stdout.trim() !== commonDir) return "project repository changed";
      const primaryRemote = yield* git.resolvePrimaryRemoteName(workspaceRoot);
      const main = yield* git.resolveDefaultBranchName(workspaceRoot, primaryRemote);
      if (!main) return "default branch cannot be verified";
      const branchBlocked = yield* retiringBranchBlocked(workspaceRoot, primaryRemote, target.branch, main);
      if (branchBlocked) return branchBlocked;
      yield* git.fetchRemoteTrackingBranch({ cwd: workspaceRoot, remoteName: primaryRemote, remoteBranch: main });
      const delivered = yield* git.execute({ operation: "StorageCleanup.finalDelivery", cwd: workspaceRoot,
        args: ["merge-base", "--is-ancestor", target.deliveredCommit, `refs/remotes/${primaryRemote}/${main}`],
        allowNonZeroExit: true,
      });
      if (delivered.exitCode !== 0) return "verified delivery is no longer on the default branch";
      const current = yield* readThreads(true);
      const threadsById = new Map([...current.threads].reverse().map(shell => [shell.id, shell]));
      const targetThreadIds = new Set(target.threadIds);
      for (const id of target.threadIds) {
        const owner = threadsById.get(id);
        if (target.deletedOwner) {
          const deleted = yield* projections.getThreadRecords(id, []);
          if (owner || deleted.thread.deletedAt === null || deleted.thread.pinnedAt != null ||
              deleted.thread.projectId !== target.projectId ||
              deleted.thread.worktreePath !== target.path || deleted.thread.branch !== target.branch)
            return "deleted owner changed";
        } else if (
          !owner || owner.pinnedAt != null || owner.settledOverride === "active" ||
          owner.projectId !== target.projectId || owner.status !== "completed" ||
          !storageCleanupThreadIdle({ ...owner, worktreePath: target.path }, now) ||
          !(
            (owner.worktreePath === target.path && owner.branch === target.branch) ||
            (owner.worktreePath === null && owner.branch === null)
          )
        )
          return "closeout owner resumed or changed";
      }
      if (yield* anotherOwner(current, target, commonDir,
        saved.retainedBranch ? [target.branch, saved.retainedBranch] : [target.branch]))
        return "branch or worktree has another owner";
      if (!saved.retainedBranch) {
        const inventory = yield* git.execute({
          operation: "StorageCleanup.branchBindings",
          cwd: workspaceRoot,
          args: ["worktree", "list", "--porcelain", "-z"],
        });
        if (inventory.stdout.split("\0").includes(`branch refs/heads/${target.branch}`))
          return "branch is checked out elsewhere";
        const ref = yield* git.execute({
          operation: "StorageCleanup.branchTip",
          cwd: workspaceRoot,
          args: ["rev-parse", "--verify", "--quiet", `refs/heads/${target.branch}`],
          allowNonZeroExit: true,
        });
        if (ref.exitCode === 0) {
          if (saved.branchDeleted) return "branch was recreated after closeout";
          if (ref.stdout.trim() !== target.expectedHead) return "branch tip changed";
          yield* git.deleteLocalBranch({
            cwd: workspaceRoot,
            refName: target.branch,
            expectedHead: target.expectedHead,
          });
        } else if (ref.exitCode !== 1) return "branch inventory unavailable";
        yield* saveJournal({ ...saved, branchDeleted: true });
      }
      for (const id of target.deletedOwner ? [] : target.threadIds) {
        const owner = yield* projections.getThreadShell(id);
        if (owner?.worktreePath === null && owner.branch === null) continue;
        if (!owner) return "owner disappeared";
        yield* engine.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(
            `cleanup:${target.expectedHead}:${owner.id}:${DateTime.toEpochMillis(owner.updatedAt)}`,
          ),
          threadId: owner.id,
          expectedWorktreePath: target.path,
          expectedBranch: target.branch,
          expectedIdle: true,
          worktreePath: null,
          branch: null,
        });
      }

      return null;
    });
    if (
      target &&
      journalPath &&
      (yield* fs.exists(journalPath))
    ) {
      const entry = {
        kind: "worktree" as const,
        path: target.path,
        threadId: null,
        threadTitle: null,
        bytes: null,
        files: null,
      };
      const saved = JSON.parse(yield* fs.readFileString(journalPath)) as Journal;
      if (!(yield* fs.exists(target.path)) || (saved.quarantinePath && (yield* fs.exists(saved.quarantinePath)))) {
      yield* withWorkspaceLease(
        target.path,
        Effect.gen(function* () {
          const snapshot = yield* readThreads(true);
          const project = snapshot.projects.find((project) => project.id === target.projectId);
          if (
            !project || saved.proofVersion !== 1 ||
            saved.workspaceRoot !== project.workspaceRoot ||
            JSON.stringify(saved.target) !== JSON.stringify(target)
          ) {
            entries.push({
              ...entry,
              outcome: "kept",
              reason: "Closeout repository or target changed.",
            });
            return;
          }
          if (saved.quarantinePath && (yield* fs.exists(saved.quarantinePath))) {
            const retained = yield* restoreQuarantine(saved);
            entries.push({ ...entry, outcome: "kept",
              reason: retained ?? "Restored a checkout from interrupted cleanup. It will be rechecked." });
            return;
          }
          const reason = yield* finalize(project.workspaceRoot, saved.commonDir);
          entries.push({
            ...entry,
            outcome: reason ? "kept" : "removed",
            reason: reason ?? removedReason(saved),
            ...(!reason && saved.ownedRemoteRepository ? { ownedRemoteRepository: saved.ownedRemoteRepository } : {}),
          });
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            entries.push({ ...entry, outcome: "failed", reason: cleanupFailureReason(error) });
          }),
        ),
      );
      return;
      }
    }
    const roots: Array<string> = [];
    for (const directory of managedWorktreesDirectories(
      serverSettings,
      config.worktreesDir,
      path,
      yield* HostProcess.HomeDirectory,
    )) {
      const root = yield* fs.exists(directory).pipe(
        Effect.flatMap((exists) => (exists ? fs.realPath(directory) : Effect.succeed(null))),
        Effect.orElseSucceed(() => null),
      );
      if (root !== null && !isFilesystemRoot(root, path)) roots.push(root);
    }
    const deletedRows = yield* sql<{ payload_json: string; workspaceRoot: string }>`
          SELECT t.payload_json, p.workspace_root AS "workspaceRoot"
          FROM orchestration_v2_projection_threads t
          JOIN projection_projects p ON p.project_id = t.project_id
          WHERE t.deleted_at IS NOT NULL
            AND (${target?.path ?? null} IS NULL OR json_extract(t.payload_json, '$.worktreePath') = ${target?.path ?? null})
        `;
    const deletedThreads = (yield* Effect.forEach(deletedRows, (row) =>
      decodeCleanupThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, workspaceRoot: row.workspaceRoot })),
      ),
    )).filter((thread) => thread.worktreePath !== null && thread.branch !== null);
    const snapshot = yield* readThreads(Boolean(target));
    const groups = Map.groupBy(
      snapshot.threads.filter((thread) => thread.worktreePath !== null),
      (thread) => path.resolve(thread.worktreePath!),
    );
    const candidates = [
      ...[...groups.values()].map((group) => worktreeOwner(group) ?? group[0]!),
      ...deletedThreads.filter((thread) => !groups.has(path.resolve(thread.worktreePath!))),
    ];
    const projectsById = new Map([...snapshot.projects].reverse().map(entry => [entry.id, entry]));
    for (const thread of candidates) {
      if (target && (thread.projectId !== target.projectId || path.resolve(thread.worktreePath!) !== target.path)) continue;
      if (scopeProjectId !== undefined && thread.projectId !== scopeProjectId) continue;
      const originalSettings = resolveWorktreeCleanup(serverSettings, thread.projectId);
      const worktreePath = path.resolve(thread.worktreePath!);
      if (review && !review.preview && !review.paths.includes(worktreePath)) continue;
      const group = groups.get(worktreePath) ?? [];
      const activityAt = Math.max(...group.map(storageCleanupActivityAt));
      const deleted = "workspaceRoot" in thread;
      if (!target && !review && !worktreeCleanupEnabled(originalSettings)) continue;
      const project = deleted
        ? { workspaceRoot: thread.workspaceRoot }
        : projectsById.get(thread.projectId);
      const entry: StorageCleanupReportEntry = {
        kind: "worktree",
        outcome: "kept",
        reason: "",
        path: worktreePath,
        threadId: thread.id,
        threadTitle: thread.title,
        bytes: null,
        files: null,
      };
      const keep = (reason: string) => entries.push({ ...entry, reason: sentence(reason) });
      yield* Effect.gen(function* () {
        const targetThreadIds = target && new Set(target.threadIds);
        if (!(yield* fs.exists(worktreePath))) return;
        if (review && !worktreeCleanupEnabled(originalSettings)) return keep("cleanup is disabled for this project");
        if (scopeProjectId && group.some(owner => owner.projectId !== scopeProjectId)) return keep("shared with another project");
        if (!target) return keep("requires a verified Tot worker closeout");
        if ((target.deletedOwner && target.discardLocalChanges) ||
            targetThreadIds!.size !== 1 || deleted !== Boolean(target.deletedOwner) ||
            thread.branch !== target.branch || !targetThreadIds!.has(thread.id) ||
            thread.pinnedAt != null || thread.settledOverride === "active" ||
            (deleted ? group.length !== 0 : group.length !== 1 ||
              group.some(member => member.status !== "completed" || !storageCleanupThreadIdle(member, now))))
          return keep("closeout owner changed, is shared, pinned, or not completed");
        if (projectBotCleanup &&
            (target.discardLocalChanges ||
             !projectBotCleanup.parentThreadId.startsWith("tot-project-bot:") ||
             thread.lineage.parentThreadId !== projectBotCleanup.parentThreadId ||
             thread.lineage.relationshipToParent !== "subagent" ||
             worktreeOwner(group)?.id !== thread.id ||
             group.some(member => member.pinnedAt != null)))
          return keep("project bot worktree ownership or retention changed");
        if (project === undefined) return keep("project is unavailable");
        if (
          thread.branch === null ||
          (!deleted && !group.every((member) => storageCleanupThreadIdle(member, now)))
        )
          return keep("thread is running or has pending work");
        if (group.some((member) => member.branch !== thread.branch))
          return keep("a subagent thread's branch differs from this worktree's branch");
        if (hasTerminal(worktreePath)) return keep("open terminal");
        // Roots are canonical, so compare canonical paths. A symlinked parent
        // (a linked drive) is fine; a symlinked worktree directory is not.
        const realPath = yield* fs.realPath(worktreePath);
        const realParent = yield* fs.realPath(path.dirname(worktreePath));
        if (realPath !== path.join(realParent, path.basename(worktreePath)))
          return keep("worktree is a symbolic link");
        if (!roots.some((root) => inside(root, realPath)))
          return keep("outside the managed worktree folder");
        if (yield* containsProjectRoot(worktreePath, [project, ...snapshot.projects]))
          return keep("contains a project checkout");
        if ((yield* fs.stat(path.join(worktreePath, ".git"))).type !== "File")
          return keep("not a linked worktree");
        const commonDir = yield* common(project.workspaceRoot);
        if (commonDir !== (yield* common(worktreePath))) return keep("worktree belongs to another repository");
        const ownership = yield* readManagedWorktreeOwner((args) => readGit(worktreePath, args));
        if (ownership?.projectId !== target.projectId ||
            ownership.threadId !== thread.id || ownership.branch !== target.branch)
          return keep("no native creation receipt owns this exact checkout and branch");
        const checkoutBranch = yield* checkedOutBranch(worktreePath);
        if (!checkoutBranch || (target.discardLocalChanges && checkoutBranch !== target.branch))
          return keep("repository or branch changed");
        const retainedBranch = checkoutBranch === target.branch ? undefined : checkoutBranch;
        const branches = retainedBranch ? [target.branch, retainedBranch] : [target.branch];
        if (yield* anotherOwner(snapshot, target, commonDir, branches))
          return keep("another native thread refers to a checkout branch");
        const remote = yield* git.resolvePrimaryRemoteName(project.workspaceRoot);
        const main = yield* git.resolveDefaultBranchName(project.workspaceRoot, remote);
        if (!main || target.branch === main) return keep("default branch is unavailable or protected");
        const branchBlock = Effect.fnUntraced(function* () {
          for (const branch of branches) {
            const blocked = yield* retiringBranchBlocked(project.workspaceRoot, remote, branch, main);
            if (blocked) return blocked;
          }
          return null;
        });
        const branchBlocked = yield* branchBlock();
        if (branchBlocked) return keep(branchBlocked);
        const changes = yield* localChangesReason(worktreePath);
        if (blocksRemoval(changes, target.discardLocalChanges)) return keep(changes);
        if (
          !deleted &&
          (!projectBotCleanup || ("scripts" in project && project.scripts.some((script) => script.runOnSettle))) &&
          group.some(
            (member) =>
              member.settledAt !== null &&
              now - Math.max(DateTime.toEpochMillis(member.updatedAt), activityAt) <
                SETTLE_SCRIPT_GRACE_MS,
          )
        )
          return keep("settled moments ago");
        const head = yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" });
        if (target && head.commitSha !== target.expectedHead)
          return keep("checkout tip changed after delivery inspection");
        const ancestry = (ancestor: string, descendant: string) => git.execute({
          operation: "StorageCleanup.verifyDelivery", cwd: project.workspaceRoot,
          args: ["merge-base", "--is-ancestor", ancestor, descendant], allowNonZeroExit: true,
        }).pipe(Effect.map(result => result.exitCode === 0));
        yield* git.fetchRemoteTrackingBranch({ cwd: project.workspaceRoot, remoteName: remote, remoteBranch: main });
        const tip = yield* git.resolveCommit({ cwd: project.workspaceRoot, revision: `refs/remotes/${remote}/${main}` });
        if (!(yield* ancestry(target.deliveredCommit, tip.commitSha)))
          return keep("delivered commit is not on the default branch");
        const hasMergedDelivery = (commit: string, exact: boolean) => Effect.gen(function* () {
          if (!exact && (yield* ancestry(commit, target.deliveredCommit))) return true;
          const proofs = yield* gitManager.mergedPullRequestsForCommit({
            cwd: project.workspaceRoot, commitSha: commit,
          });
          for (const proof of proofs) {
            if (proof.baseRefName !== main || !(yield* ancestry(proof.mergeCommitSha, target.deliveredCommit)))
              continue;
            if (proof.headSha === commit || (!exact && (yield* ancestry(commit, proof.headSha))))
              return true;
          }
          return false;
        });
        if (!(yield* hasMergedDelivery(head.commitSha, Boolean(target.discardLocalChanges))))
          return keep("no verified merged delivery contains this checkout tip");
        if (retainedBranch) {
          // A worker that switched branches may have deleted the one it was assigned; a branch
          // that no longer exists holds nothing to deliver.
          const assigned = yield* git.execute({
            operation: "StorageCleanup.assignedBranch", cwd: project.workspaceRoot,
            args: ["rev-parse", "--verify", "--quiet", `refs/heads/${target.branch}`], allowNonZeroExit: true,
          });
          if (assigned.exitCode > 1) return keep("assigned branch inventory is unavailable");
          if (assigned.exitCode === 0 && !(yield* hasMergedDelivery(assigned.stdout.trim(), false)))
            return keep("no verified merged delivery contains the assigned branch tip");
        }
        if (target) {
          // Inactive turns can retain idle sessions. Release only these exact owners after
          // delivery/file checks; a shared session stays alive for its other attachments.
          for (const owner of group) {
            const current = yield* projections.getThreadShell(owner.id);
            if (!current || !storageCleanupThreadIdle(current, now))
              return keep("owner resumed before session release");
            const context = yield* projections.getThreadProviderContext(owner.id);
            for (const session of context.providerSessions)
              yield* providerSessions.detach({ providerSessionId: session.id, threadId: owner.id,
                detail: "Delivered worktree closeout", revokeMcpCredential: true, releaseIfUnused: true });
          }
        }
        // Threads, queued deletion work and provider sessions as they are now, so a
        // queued turn, resumed session or new thread sharing this path cancels
        // the removal. Read only this path's threads: a full snapshot per
        // worktree takes seconds on large databases.
        const blockedSinceCheck = Effect.fnUntraced(function* () {
          const latestProjects = yield* projectStore.listShells();
          if (yield* containsProjectRoot(worktreePath, [project, ...latestProjects]))
            return "contains a project checkout";
          const latest = yield* Effect.filter(
            yield* projections.getThreadWorktreePaths(true),
            (entry) => {
              const resolved = path.resolve(entry.worktreePath);
              if (resolved === worktreePath || inside(worktreePath, resolved)) return Effect.succeed(true);
              return fs.realPath(resolved).pipe(
                Effect.map(real => pathKey(real) === pathKey(realPath) || inside(realPath, real)),
                Effect.orElseSucceed(() => false),
              );
            },
          );
          if (hasTerminal(worktreePath)) return "open terminal";
          if (deleted) {
            if (latest.length > 0) return "another thread still uses this checkout";
            // V2 deletion queues durable cleanup. Do not remove its checkout until
            // every effect has finished successfully or was explicitly cancelled.
            const pendingCleanup = yield* sql`
              SELECT 1 FROM orchestration_v2_effect_outbox
              WHERE thread_id = ${thread.id} AND status NOT IN ('succeeded', 'cancelled') LIMIT 1
            `;
            if (pendingCleanup.length > 0) return "thread deletion is still pending";
          } else {
            const latestShells = yield* Effect.forEach(latest, (entry) =>
              projections.getThreadShell(entry.threadId),
            );
            const latestGroup = latestShells.filter((shell) => shell !== null);
            const latestOwner = worktreeOwner(latestGroup);
            if (
              latestGroup.length !== group.length ||
              latestOwner?.id !== thread.id || latestOwner?.branch !== thread.branch ||
              latestGroup.some((shell) => {
                const previous = group.find((member) => member.id === shell.id);
                return (
                  previous === undefined ||
                  shell.branch !== thread.branch ||
                  !Equal.equals(shell.settledAt, previous.settledAt) ||
                  shell.pinnedAt != null || shell.settledOverride === "active" ||
                  shell.status !== "completed" ||
                  (shell.settledAt !== null &&
                    !Equal.equals(shell.updatedAt, previous.updatedAt)) ||
                  !storageCleanupThreadIdle(shell, now) ||
                  path.resolve(shell.worktreePath!) !== worktreePath ||
                  storageCleanupActivityAt(shell) !== storageCleanupActivityAt(previous)
                );
              })
            )
              return "thread activity or shared worktree changed since check";
          }
          // Sessions can outlive their run and can be shared across app threads.
          const sessionRows = yield* sql<{ payload_json: string }>`
            SELECT payload_json FROM orchestration_v2_projection_provider_sessions
            WHERE status != 'stopped'
          `;
          const sessions = yield* Effect.forEach(sessionRows, (row) =>
            decodeCleanupSession(row.payload_json),
          );
          // A stored session can stay ready after its runtime was released,
          // for example once every thread detached; only a live one holds it.
          for (const session of sessions) {
            const cwd = path.resolve(session.cwd);
            if (
              (cwd === worktreePath || inside(worktreePath, cwd)) &&
              (yield* providerSessions.isLive(session.id))
            )
              return "provider session is still open";
          }
          return null;
        });
        const blocked = yield* blockedSinceCheck();
        if (blocked !== null) return keep(blocked);
        const bytes = yield* measureWorktree(worktreePath);
        const finalBranchBlocked = yield* branchBlock();
        if (finalBranchBlocked) return keep(finalBranchBlocked);
        const occupied = yield* blockedSinceCheck();
        if (occupied) return keep(occupied);
        if (ownership !== null && JSON.stringify(ownership) !== JSON.stringify(
            yield* readManagedWorktreeOwner((args) => readGit(worktreePath, args))))
          return keep("checkout creation receipt changed");
        if ((yield* checkedOutBranch(worktreePath)) !== checkoutBranch) return keep("checkout branch changed");
        if ((yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" })).commitSha !== target.expectedHead)
          return keep("checkout tip changed");
        const latestFiles = yield* localChangesReason(worktreePath);
        if (blocksRemoval(latestFiles, target.discardLocalChanges))
          return keep(latestFiles);
        // Git's non-force removal still erases ignored files. Move first so a
        // late write at the old path cannot be swept up by the final Git command.
        const quarantineDir = yield* fs.makeTempDirectory({ directory: realParent, prefix: ".tot-closeout-" });
        const quarantinePath = path.join(quarantineDir, "checkout");
        const journal: Journal = { target, workspaceRoot: project.workspaceRoot, commonDir, proofVersion: 1, quarantinePath,
          ...(retainedBranch ? { retainedBranch }
            : ownership.unpublishedOrigin ? { ownedRemoteRepository: ownership.unpublishedOrigin } : {}) };
        yield* saveJournal(journal);
        yield* cleanupGit(project.workspaceRoot,
          ["worktree", "move", "--", worktreePath, quarantinePath], "git worktree move"
        ).pipe(Effect.tapError(() => removeEmptyQuarantine(quarantineDir)));
        const lateChange = yield* Effect.gen(function* () {
          const occupied = yield* blockedSinceCheck();
          if (occupied) return occupied;
          if ((yield* checkedOutBranch(quarantinePath)) !== checkoutBranch ||
            (yield* git.resolveCommit({ cwd: quarantinePath, revision: "HEAD" })).commitSha !== target.expectedHead)
            return "checkout branch or tip changed";
          const changed = yield* localChangesReason(quarantinePath);
          if (blocksRemoval(changed, target.discardLocalChanges))
            return changed;
          if (yield* fs.exists(worktreePath)) return "the original checkout path was reused";
          yield* cleanupGit(project.workspaceRoot,
            ["-c", "status.showUntrackedFiles=normal", "worktree", "remove",
              ...(target.discardLocalChanges ? ["--force"] : []), "--", quarantinePath],
            "git worktree remove");
          return null;
        }).pipe(Effect.tapError(() => restoreQuarantine(journal).pipe(Effect.ignore)));
        if (lateChange) {
          const saved = yield* restoreQuarantine(journal);
          return keep(saved ?? lateChange);
        }
        yield* removeEmptyQuarantine(quarantineDir);
        if (yield* fs.exists(worktreePath)) return keep("worktree removed; the original path was reused");
        const reason = yield* finalize(project.workspaceRoot, commonDir);
        if (reason) return keep(`worktree removed; ${reason}`);
        entries.push({
          ...entry, outcome: "removed", bytes,
          reason: target.discardLocalChanges ? "Delivered checkout and authorized files removed." : removedReason(journal),
          ...(journal.ownedRemoteRepository ? { ownedRemoteRepository: journal.ownedRemoteRepository } : {}),
        });
        yield* gitManager.invalidateStatus(project.workspaceRoot);
        yield* Effect.logInfo("storage cleanup removed worktree", { threadId: thread.id });
      }).pipe(
        (effect) => withWorkspaceLease(worktreePath, effect),
        Effect.catch((error) =>
          Effect.gen(function* () {
            entries.push({
              ...entry,
              outcome: "failed",
              reason: cleanupFailureReason(error),
            });
            yield* Effect.logWarning("storage cleanup failed for worktree", {
              threadId: thread.id,
              error,
            });
          }),
        ),
      );
    }
    if (target && entries.length === 0)
      entries.push({ kind: "worktree", outcome: "kept", reason: "No exact managed checkout binding matches this closeout.",
        path: target.path, threadId: null, threadTitle: null, bytes: null, files: null });
    if (!target && scopeProjectId === undefined) yield* reportOrphanWorktrees(
      roots,
      yield* projectStore.list({ includeDeleted: true }),
      entries,
    );
  });

  const cleanFiles = Effect.fn("StorageCleanup.cleanFiles")(function* (
    root: string,
    days: number | null,
    now: number,
    rotatedLogs: boolean,
    removed: { files: number; bytes: number },
  ) {
    if (days === null || !(yield* fs.exists(root))) return removed;
    const realRoot = yield* fs.realPath(root);
    if (realRoot !== path.resolve(root)) return removed;
    const visit = Effect.fn("StorageCleanup.visitFiles")(function* (
      directory: string,
    ): Effect.fn.Return<void, PlatformError | ServerSettingsError> {
      for (const name of yield* fs.readDirectory(directory)) {
        const target = path.join(directory, name);
        if ((yield* fs.realPath(target)) !== target || !inside(realRoot, target)) continue;
        const stat = yield* fs.stat(target);
        if (stat.type === "Directory" && rotatedLogs) {
          yield* visit(target);
        } else if (stat.type === "File" && (!rotatedLogs || /\.(?:log|ndjson)\.\d+$/.test(name))) {
          const modified = Option.getOrNull(stat.mtime);
          if (modified !== null && modified.getTime() < now - days * DAY_MS) {
            const current = (yield* settingsService.getSettings).storageCleanup;
            if ((rotatedLogs ? current.logsAfterDays : current.browserArtifactsAfterDays) !== days)
              return;
            yield* fs.remove(target);
            removed.files++;
            removed.bytes += Number(stat.size);
          }
        }
      }
    });
    yield* visit(realRoot);
    return removed;
  });

  const reportRef = yield* SubscriptionRef.make<StorageCleanupReport | null>(null);
  const sweep = Effect.fn("StorageCleanup.sweep")(function* (
    trigger: StorageCleanupReport["trigger"],
    target?: ManagedWorktreeCleanup,
    scopeProjectId?: ProjectId,
    review?: { preview: boolean; paths: readonly string[] },
  ) {
    const now = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const entries: StorageCleanupReportEntry[] = [];
    yield* cleanWorktrees(serverSettings, now, entries, target, scopeProjectId, review).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          entries.push({
            kind: "worktree",
            outcome: "failed",
            reason: cleanupFailureReason(error),
            path: null,
            threadId: null,
            threadTitle: null,
            bytes: null,
            files: null,
          });
          yield* Effect.logWarning("worktree cleanup failed", { error });
        }),
      ),
    );
    for (const category of [
      {
        kind: "browser-artifacts" as const,
        root: config.browserArtifactsDir,
        days: settings.browserArtifactsAfterDays,
        label: "browser artifacts",
      },
      {
        kind: "logs" as const,
        root: config.logsDir,
        days: settings.logsAfterDays,
        label: "rotated logs",
      },
    ]) {
      if (target || scopeProjectId !== undefined || category.days === null) continue;
      const removed = { files: 0, bytes: 0 };
      yield* cleanFiles(category.root, category.days, now, category.kind === "logs", removed).pipe(
        Effect.map(({ files, bytes }) =>
          entries.push({
            kind: category.kind,
            outcome: files > 0 ? "removed" : "kept",
            reason: files === 0 ? "No expired files" : `Removed ${files} ${category.label}`,
            path: null,
            threadId: null,
            threadTitle: null,
            bytes: files > 0 ? bytes : null,
            files: files > 0 ? files : null,
          }),
        ),
        Effect.catch((error) =>
          Effect.gen(function* () {
            entries.push({
              kind: category.kind,
              outcome: "failed",
              reason: cleanupFailureReason(error),
              path: null,
              threadId: null,
              threadTitle: null,
              bytes: removed.files > 0 ? removed.bytes : null,
              files: removed.files > 0 ? removed.files : null,
            });
            yield* Effect.logWarning("storage file cleanup failed", { kind: category.kind, error });
          }),
        ),
      );
    }
    const counts = { removed: 0, kept: 0, failed: 0 };
    let bytesFreed = 0;
    for (const entry of entries) {
      counts[entry.outcome]++;
      if (entry.outcome !== "kept") bytesFreed += entry.bytes ?? 0;
    }
    const priority = (entry: StorageCleanupReportEntry) =>
      entry.outcome === "failed"
        ? 0
        : entry.outcome === "removed"
          ? 1
          : entry.kind === "worktree" && entry.threadId === null
            ? 2
            : 3;
    const latestReport: StorageCleanupReport = {
      trigger,
      startedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
      finishedAt: DateTime.formatIso(yield* DateTime.now),
      entries: entries.sort((a, b) => priority(a) - priority(b)).slice(0, REPORT_ENTRY_LIMIT),
      counts,
      bytesFreed,
      omittedCount: Math.max(0, entries.length - REPORT_ENTRY_LIMIT),
    };
    if (!review?.preview) yield* SubscriptionRef.set(reportRef, latestReport);
    return latestReport;
  });
  const automaticSweepQueued = yield* Ref.make(false);
  const worker = yield* makeDrainableWorker(
    (completion: Deferred.Deferred<StorageCleanupReport, ServerSettingsError> | undefined) =>
      (completion === undefined ? Ref.set(automaticSweepQueued, false) : Effect.void).pipe(
        Effect.andThen(sweep(completion === undefined ? "automatic" : "manual")),
        Effect.exit,
        Effect.flatMap((exit) =>
          completion === undefined
            ? exit.pipe(
                Effect.asVoid,
                Effect.catchCause((cause) =>
                  Effect.logWarning("storage cleanup failed", { cause }),
                ),
              )
            : Deferred.done(completion, exit).pipe(Effect.asVoid),
        ),
      ),
  );
  const requestSweep = Ref.getAndSet(automaticSweepQueued, true).pipe(
    Effect.flatMap((queued) => (queued ? Effect.void : worker.enqueue(undefined))),
  );
  const runNow = Effect.gen(function* () {
    const completion = yield* Deferred.make<StorageCleanupReport, ServerSettingsError>();
    yield* worker.enqueue(completion);
    return yield* Deferred.await(completion);
  });

  const start = Effect.fn("StorageCleanup.start")(function* () {
    const unsubscribe = yield* terminals.subscribeMetadata((event) =>
      Effect.sync(() => {
        if (event.type === "snapshot") {
          liveTerminals.clear();
          for (const terminal of event.terminals) noteTerminal(terminal);
        } else if (event.type === "upsert") {
          noteTerminal(event.terminal);
        } else {
          const threadTerminals = liveTerminals.get(event.threadId);
          threadTerminals?.delete(event.terminalId);
          if (threadTerminals?.size === 0) liveTerminals.delete(event.threadId);
        }
      }),
    );
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
    const changes = yield* settingsService.subscribeChanges;
    const events = engine.streamDomainEvents;
    let lastSettings = yield* settingsService.getSettings.pipe(Effect.orDie);
    yield* forkParked(
      requestSweep.pipe(
        Effect.andThen(worker.drain),
        Effect.repeat(Schedule.spaced("1 hour")),
        Effect.asVoid,
      ),
    );
    yield* forkParked(
      Stream.runForEach(changes, (settings) => {
        if (
          Equal.equals(settings.storageCleanup, lastSettings.storageCleanup) &&
          Equal.equals(settings.worktreeCleanup, lastSettings.worktreeCleanup) &&
          sameProjectWorktreePolicies(settings, lastSettings)
        )
          return Effect.void;
        lastSettings = settings;
        return requestSweep;
      }),
    );
    yield* forkParked(
      Stream.runForEach(events, (event) =>
        (event.type === "thread.deleted" ||
          (event.type === "provider-session.updated" &&
            (event.payload.status === "stopped" || event.payload.status === "error"))) &&
        anyWorktreePolicy(lastSettings, (rules) => rules.worktreeOnDelete)
          ? requestSweep
          : Effect.void,
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Storage cleanup event stream failed", { cause }),
        ),
      ),
    );
  });
  yield* start();
  return StorageCleanup.of({
    runNow,
    runWorktree: target => sweep("manual", target),
    runProject: (projectId, review) => sweep("manual", undefined, projectId, review),
    latestReport: SubscriptionRef.get(reportRef),
    reports: SubscriptionRef.changes(reportRef),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(StorageCleanup, make);
