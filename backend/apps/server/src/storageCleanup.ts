// @effect-diagnostics nodeBuiltinImport:off preferSchemaOverJson:off - Tot cleanup handoff receipts are hashed and stored as plain JSON shared with the Tot host.
import { archiveCleanupHandoffs } from "./cleanupHandoffs.ts";
import { createHash } from "node:crypto";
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

// Use the configured upstream policy for ignored files, while retaining all
// tracked and untracked edits in managed closeout unless discard was authorized.
const managedWorktreeRules = (rules: WorktreeCleanupRules): WorktreeCleanupRules =>
  rules.worktreeKeepWhen === "tracked-changes"
    ? { ...rules, worktreeKeepWhen: "uncommitted-changes" }
    : rules;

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

/**
 * Whether the host's pull request proves this worktree's head was merged. A
 * squash or rebase merge leaves the head outside the default branch, so the
 * merged pull request then has to name this exact commit.
 */
export function storageCleanupPullRequestMerged(
  pullRequest: Pick<
    GitManager.GitBranchPullRequest,
    "state" | "headRef" | "baseRef" | "headSha"
  > | null,
  worktree: {
    readonly branch: string;
    readonly defaultBranch: string;
    readonly headSha: string;
    readonly integrated: boolean;
  },
): boolean {
  return (
    pullRequest?.state === "merged" &&
    (worktree.integrated ||
      (pullRequest.headRef === worktree.branch &&
        pullRequest.baseRef === worktree.defaultBranch &&
        pullRequest.headSha === worktree.headSha))
  );
}

export class StorageCleanup extends Context.Service<
  StorageCleanup,
  {
    readonly runNow: Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    readonly runWorktree: (target: ManagedWorktreeCleanup) => Effect.Effect<StorageCleanupReport, ServerSettingsError>;
    /** The regular retention rules, applied only to one project's managed worktrees. */
    readonly runProject: (projectId: ProjectId) => Effect.Effect<StorageCleanupReport, ServerSettingsError>;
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

  // Whether cwd stopped being a checkout of this branch. Two small Git reads,
  // since every worktree in a sweep is asked; statusDetailsLocal also diffs and
  // counts.
  const branchChanged = Effect.fn("StorageCleanup.branchChanged")(function* (
    cwd: string,
    branch: string | null,
  ) {
    const failure = (detail: string) =>
      new GitCommandError({
        operation: "StorageCleanup.branchChanged",
        command: "git",
        cwd,
        detail,
      });
    // Null when cwd is not a repository, or is gone. Git's own messages are
    // matched, so they must not be translated.
    const read = Effect.fnUntraced(function* (args: string[], allowedExitCode?: number) {
      const result = yield* git
        .execute({
          operation: "StorageCleanup.branchChanged",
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
    if (index === null) return true;
    if (yield* fs.exists(`${path.resolve(cwd, index.stdout.trim())}.lock`))
      return yield* failure(
        "Git index is locked. Status will resume when the index lock is removed.",
      );
    // Exits 1 for a detached HEAD. Reads the full ref name, which is never
    // shortened to "heads/<branch>" when a tag shares the branch name.
    const head = yield* read(["symbolic-ref", "--quiet", "HEAD"], 1);
    if (head === null) return true;
    const ref = head.exitCode === 0 ? head.stdout.trim() : "";
    const name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length).trim() : null;
    return (name?.startsWith("(") ? null : name) !== branch;
  });

  const localChangesReason = Effect.fn("StorageCleanup.localChangesReason")(function* (
    cwd: string,
    rules: WorktreeCleanupRules,
    preserveHandoffs = false,
  ) {
    const status = yield* git.execute({
      operation: "StorageCleanup.localChanges",
      cwd,
      args: [
        "status",
        "--porcelain=v1",
        "-z",
        "--ignore-submodules=none",
        rules.worktreeKeepWhen === "tracked-changes"
          ? "--untracked-files=no"
          : "--untracked-files=all",
      ],
      maxOutputBytes: 64 * 1024,
    });
    if (status.stdoutTruncated) return "local changes exceed the inspection limit";
    const records = status.stdout.split("\0").filter(Boolean);
    let count = 0;
    for (let i = 0; i < records.length; i++) {
      count++;
      if (/^[RC]|^.[RC]/.test(records[i]!)) i++;
    }
    if (count > 0) return `has uncommitted changes (${count} ${count === 1 ? "file" : "files"})`;
    if (rules.worktreeKeepWhen !== "any-local-files" && !preserveHandoffs) return null;
    const ignored = yield* git.execute({
      operation: "StorageCleanup.ignoredFiles",
      cwd,
      args: ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"],
      maxOutputBytes: 64 * 1024,
    });
    if (ignored.stdoutTruncated) return "ignored files exceed the inspection limit";
    const handoffsArchived = preserveHandoffs && ignored.stdout.split("\0").includes(".tot/") &&
      (yield* Effect.promise(() => archiveCleanupHandoffs(cwd, path.join(config.stateDir, "cleanup-handoffs"))));
    const file = ignored.stdout
      .split("\0")
      .find((entry) => entry !== "" &&
        (rules.worktreeKeepWhen === "any-local-files" || entry === ".tot/") &&
        !(entry === ".tot/" && handoffsArchived) && !/(^|\/)node_modules\/$/.test(entry));
    return file === undefined ? null : `has ignored files (${file})`;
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

  const cleanWorktrees = Effect.fn("StorageCleanup.cleanWorktrees")(function* (
    serverSettings: ServerSettings,
    now: number,
    entries: StorageCleanupReportEntry[],
    target?: ManagedWorktreeCleanup,
    scopeProjectId?: ProjectId,
  ) {
    if (!target && !anyWorktreePolicy(serverSettings, worktreeCleanupEnabled)) return;
    const projectBotCleanup = target?.projectBotCleanup;
    const journalPath =
      target && !projectBotCleanup &&
      path.join(
        config.stateDir,
        "managed-closeouts",
        `${createHash("sha256").update(JSON.stringify(target)).digest("hex")}.json`,
      );
    const saveJournal = (value: unknown) => Effect.gen(function* () {
      const temporary = `${journalPath}.next`;
      yield* fs.makeDirectory(path.dirname(journalPath!), { recursive: true });
      yield* fs.writeFileString(temporary, JSON.stringify(value));
      yield* fs.rename(temporary, journalPath!);
    });
    /**
     * Why the project's own checkout was not fast-forwarded, when it was not. That checkout is the
     * user's: on another branch, with local changes or with work running, it is left exactly as it
     * is, and the delivered worktree's closeout still completes. (Tot: before, this held every
     * closeout in the project as "kept" and its branches were never removed.)
     */
    let mainLeft: string | null = null;
    const mainOutcome = () =>
      mainLeft ? `main checkout left as is (${mainLeft})` : "main synchronized";
    const finalize = Effect.fnUntraced(function* (workspaceRoot: string, commonDir: string) {
      if (!target) return "missing exact closeout target";
      const repository = yield* git.execute({
        operation: "StorageCleanup.repository",
        cwd: workspaceRoot,
        args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      });
      if (repository.stdout.trim() !== commonDir) return "project repository changed";
      const primaryRemote = yield* git.resolvePrimaryRemoteName(workspaceRoot);
      const defaultBranch = yield* git.resolveDefaultBranchName(workspaceRoot, primaryRemote);
      if (!defaultBranch || target.branch === defaultBranch) return "default branch is protected";
      const current = yield* readThreads(true);
      const threadsById = new Map([...current.threads].reverse().map(shell => [shell.id, shell]));
      const targetThreadIds = new Set(target.threadIds);
      for (const id of target.threadIds) {
        const owner = threadsById.get(id);
        if (
          !owner ||
          owner.projectId !== target.projectId ||
          !storageCleanupThreadIdle({ ...owner, worktreePath: target.path }, now) ||
          !(
            (owner.worktreePath === target.path && owner.branch === target.branch) ||
            (owner.worktreePath === null && owner.branch === null)
          )
        )
          return "closeout owner resumed or changed";
      }
      if (
        current.threads.some(
          (shell) =>
            !targetThreadIds.has(shell.id) &&
            (shell.worktreePath === target.path ||
              (shell.projectId === target.projectId && shell.branch === target.branch)),
        )
      )
        return "branch or worktree has another owner";
      const inventory = yield* git.execute({
        operation: "StorageCleanup.branchBindings",
        cwd: workspaceRoot,
        args: ["worktree", "list", "--porcelain", "-z"],
      });
      if (inventory.stdout.split("\0").includes(`branch refs/heads/${target.branch}`))
        return "branch is checked out elsewhere";
      const saved = JSON.parse(yield* fs.readFileString(journalPath!));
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
      for (const id of target.threadIds) {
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
      mainLeft = yield* withWorkspaceLease(
        workspaceRoot,
        Effect.gen(function* () {
          const mainObstruction = Effect.fnUntraced(function* () {
            const latest = yield* readThreads(true);
            if (
              latest.threads.some(
                (shell) =>
                  (shell.worktreePath === null ||
                    path.resolve(shell.worktreePath) === path.resolve(workspaceRoot)) &&
                  shell.projectId === target.projectId &&
                  !storageCleanupThreadIdle({ ...shell, worktreePath: workspaceRoot }, now),
              )
            )
              return "main checkout has active work";
            if (hasTerminal(workspaceRoot)) return "main checkout has an open terminal";
            const sessions = yield* sql<{ payload_json: string }>`
          SELECT payload_json FROM orchestration_v2_projection_provider_sessions WHERE status != 'stopped'
        `;
            for (const row of sessions) {
              const session = yield* decodeCleanupSession(row.payload_json);
              if (
                (path.resolve(session.cwd) === path.resolve(workspaceRoot) ||
                  inside(workspaceRoot, session.cwd)) &&
                (yield* providerSessions.isLive(session.id))
              )
                return "main checkout has a live provider session";
            }
            return null;
          });
          const obstruction = yield* mainObstruction();
          if (obstruction) return obstruction;
          const remote = yield* git.resolvePrimaryRemoteName(workspaceRoot);
          const main = yield* git.resolveDefaultBranchName(workspaceRoot, remote);
          if (!main) return "default branch unavailable for main synchronization";
          if (yield* branchChanged(workspaceRoot, main))
            return "main checkout is on another branch";
          const dirty = yield* localChangesReason(workspaceRoot, {
            worktreeKeepWhen: "uncommitted-changes",
          } as WorktreeCleanupRules);
          if (dirty) return `main checkout ${dirty}`;
          yield* git.fetchRemoteTrackingBranch({
            cwd: workspaceRoot,
            remoteName: remote,
            remoteBranch: main,
          });
          const status = yield* git.execute({
            operation: "StorageCleanup.mainAncestor",
            cwd: workspaceRoot,
            args: ["merge-base", "--is-ancestor", "HEAD", `refs/remotes/${remote}/${main}`],
            allowNonZeroExit: true,
          });
          if (status.exitCode !== 0) return "main checkout has unmerged local commits";
          const changed = yield* mainObstruction();
          if (changed) return changed;
          if (yield* branchChanged(workspaceRoot, main))
            return "main checkout branch changed during fetch";
          const finalChanges = yield* localChangesReason(workspaceRoot, {
            worktreeKeepWhen: "uncommitted-changes",
          } as WorktreeCleanupRules);
          if (finalChanges) return `main checkout ${finalChanges}`;
          yield* cleanupGit(
            workspaceRoot,
            ["-c", "merge.autostash=false", "merge", "--ff-only", "--no-overwrite-ignore", `refs/remotes/${remote}/${main}`],
            "git merge --ff-only",
          );
          return null;
        }),
      );
      return null;
    });
    if (
      target &&
      journalPath &&
      !(yield* fs.exists(target.path)) &&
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
      yield* withWorkspaceLease(
        target.path,
        Effect.gen(function* () {
          const saved = JSON.parse(yield* fs.readFileString(journalPath));
          const snapshot = yield* readThreads(true);
          const project = snapshot.projects.find((project) => project.id === target.projectId);
          if (
            !project ||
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
          const reason = yield* finalize(project.workspaceRoot, saved.commonDir);
          entries.push({
            ...entry,
            outcome: reason ? "kept" : "removed",
            reason: reason ?? `Delivered checkout closed out; ${mainOutcome()}.`,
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
        `;
    const deletedThreads = (yield* Effect.forEach(deletedRows, (row) =>
      decodeCleanupThread(row.payload_json).pipe(
        Effect.map((thread) => ({ ...thread, workspaceRoot: row.workspaceRoot })),
      ),
    )).filter((thread) => thread.worktreePath !== null && thread.branch !== null);
    const snapshot = yield* readThreads(Boolean(target));
    const refreshedDefaultRefs = new Map<string, Set<string>>();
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
      const group = groups.get(worktreePath) ?? [];
      const activityAt = Math.max(...group.map(storageCleanupActivityAt));
      const deleted = "workspaceRoot" in thread;
      const botWorktree = !target && !deleted &&
        thread.lineage.rootThreadId.startsWith("tot-project-bot:");
      const settings = target || botWorktree
        ? managedWorktreeRules(originalSettings)
        : originalSettings;
      if (!target && !worktreeCleanupEnabled(originalSettings)) continue;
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
        if (deleted && !settings.worktreeOnDelete) return keep("no rules apply");
        if (target && (deleted || thread.branch !== target.branch ||
            group.length !== targetThreadIds!.size ||
            group.some(member => !targetThreadIds!.has(member.id) || !storageCleanupThreadIdle(member, now))))
          return keep("closeout owners or branch changed, or an owner is not idle");
        if (projectBotCleanup &&
            (target.discardLocalChanges ||
             !projectBotCleanup.parentThreadId.startsWith("tot-project-bot:") ||
             thread.lineage.parentThreadId !== projectBotCleanup.parentThreadId ||
             thread.lineage.relationshipToParent !== "subagent" ||
             worktreeOwner(group)?.id !== thread.id ||
             group.some(member => member.pinnedAt != null)))
          return keep("project bot worktree ownership or retention changed");
        if (!target && group.length > 1 && worktreeOwner(group) === undefined)
          return keep(`shared by ${group.length} threads`);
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
        if (target) {
          const common = (cwd: string) =>
            git.execute({
              operation: "StorageCleanup.commonDir",
              cwd,
              args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
            });
          const rootRepo = yield* common(project.workspaceRoot);
          const checkoutRepo = yield* common(worktreePath);
          if (rootRepo.stdout.trim() !== checkoutRepo.stdout.trim())
            return keep("worktree belongs to another repository");
        }
        if (yield* branchChanged(worktreePath, thread.branch))
          return keep("repository or branch changed");
        const changes = target?.discardLocalChanges ? null : yield* localChangesReason(worktreePath, settings, Boolean(target));
        if (changes !== null) return keep(changes);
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
        if (target && !projectBotCleanup) {
          const remote = yield* git.resolvePrimaryRemoteName(project.workspaceRoot);
          const main = yield* git.resolveDefaultBranchName(project.workspaceRoot, remote);
          if (!main) return keep("default branch is unavailable");
          if (target.branch === main) return keep("default branch is protected");
          if (target.discardLocalChanges) {
            const pr = yield* gitManager.branchPullRequest({ cwd: worktreePath, branch: target.branch }, { refresh: true });
            if (!pr || pr.state !== "merged" || pr.headSha !== head.commitSha ||
                pr.headRef !== target.branch || pr.baseRef !== main)
              return keep("explicit discard requires an exact merged PR into the default branch");
          }
          yield* git.fetchRemoteTrackingBranch({ cwd: project.workspaceRoot, remoteName: remote, remoteBranch: main });
          const tip = yield* git.resolveCommit({ cwd: project.workspaceRoot, revision: `refs/remotes/${remote}/${main}` });
          const delivered = yield* git.execute({ operation: "StorageCleanup.verifyDefaultBranch", cwd: project.workspaceRoot,
            args: ["merge-base", "--is-ancestor", target.deliveredCommit, tip.commitSha], allowNonZeroExit: true });
          if (delivered.exitCode !== 0) return keep("delivered commit is not on the default branch");
          const integrated = yield* git.execute({ operation: "StorageCleanup.verifyDelivery", cwd: project.workspaceRoot,
            args: ["merge-base", "--is-ancestor", head.commitSha, target.deliveredCommit], allowNonZeroExit: true });
          if (integrated.exitCode !== 0) {
            // Squash/rebase merges need an exact merged-PR head for this default branch.
            // The delivery checkpoint was verified above; later main commits do not undo it.
            const merged = yield* Effect.gen(function* () {
              const pr = yield* gitManager.branchPullRequest({ cwd: worktreePath, branch: target.branch }, { refresh: true });
              if (!pr || pr.state !== "merged" || pr.headSha !== head.commitSha || pr.headRef !== target.branch) return false;
              return pr.baseRef === main;
            }).pipe(Effect.orElseSucceed(() => false));
            if (!merged) {
              const contained = yield* Effect.gen(function* () {
                const proofs = yield* gitManager.mergedPullRequestsForCommit({ cwd: project.workspaceRoot, commitSha: head.commitSha });
                for (const proof of proofs) {
                  if (proof.baseRefName !== main) continue;
                  const published = yield* git.execute({ operation: "StorageCleanup.verifyMergedDelivery", cwd: project.workspaceRoot,
                    args: ["merge-base", "--is-ancestor", proof.mergeCommitSha, target.deliveredCommit], allowNonZeroExit: true });
                  if (published.exitCode !== 0) continue;
                  // Deleted source branches can still be fetched by their exact published head.
                  const knownHead = yield* git.resolveCommit({ cwd: project.workspaceRoot, revision: proof.headSha }).pipe(Effect.option);
                  if (Option.isNone(knownHead)) yield* git.execute({ operation: "StorageCleanup.fetchDeliveredHead", cwd: project.workspaceRoot,
                    args: ["fetch", "--no-tags", remote, proof.headSha] });
                  const includesCheckout = yield* git.execute({ operation: "StorageCleanup.verifyDeliveredSource", cwd: project.workspaceRoot,
                    args: ["merge-base", "--is-ancestor", head.commitSha, proof.headSha], allowNonZeroExit: true });
                  if (includesCheckout.exitCode === 0) return true;
                }
                return false;
              }).pipe(Effect.orElseSucceed(() => false));
              // Work folded into another pushed branch (e.g. several worker branches carried by one
              // PR) is safe on the remote; keeping this checkout only leaves a stale copy behind.
              const carried = contained || (yield* Effect.gen(function* () {
                yield* git.execute({ operation: "StorageCleanup.fetchCarryingBranches", cwd: project.workspaceRoot,
                  args: ["fetch", "--no-tags", remote] });
                const refs = yield* git.execute({ operation: "StorageCleanup.findCarryingBranches", cwd: project.workspaceRoot,
                  args: ["for-each-ref", "--format=%(refname)", "--contains", head.commitSha, `refs/remotes/${remote}/`],
                  allowNonZeroExit: true });
                if (refs.exitCode !== 0) return false;
                const own = new Set([`refs/remotes/${remote}/${target.branch}`, `refs/remotes/${remote}/HEAD`]);
                return refs.stdout.split("\n").map((ref) => ref.trim()).some((ref) => ref && !own.has(ref));
              }).pipe(Effect.orElseSucceed(() => false)));
              if (!carried) return keep("no verified merged delivery contains this checkout tip");
            }
          }
        }
        const checkProjectBotDelivery = Effect.fnUntraced(function* () {
          if (!projectBotCleanup || !target) return true;
          const integration = projectBotCleanup.integrationThreadId
            ? yield* projections.getThreadShell(projectBotCleanup.integrationThreadId)
            : null;
          if (projectBotCleanup.integrationThreadId && integration?.projectId !== thread.projectId)
            return false;
          const cwd = integration?.worktreePath ?? project.workspaceRoot;
          if (pathKey(cwd) === pathKey(worktreePath)) return false;
          const expected = yield* git.execute({ operation: "StorageCleanup.verifyProjectBotDelivery", cwd,
            args: ["merge-base", "--is-ancestor", target.deliveredCommit, "HEAD"], allowNonZeroExit: true });
          const source = yield* git.execute({ operation: "StorageCleanup.verifyProjectBotSource", cwd,
            args: ["merge-base", "--is-ancestor", head.commitSha, target.deliveredCommit], allowNonZeroExit: true });
          return expected.exitCode === 0 && source.exitCode === 0;
        });
        if (projectBotCleanup && !(yield* checkProjectBotDelivery()))
          return keep("verified integration checkpoint is no longer present");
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
        const old =
          !deleted &&
          settings.worktreeAfterDays !== null &&
          activityAt < now - settings.worktreeAfterDays * DAY_MS;
        const settledFor =
          deleted || thread.settledAt === null
            ? null
            : now - Math.max(DateTime.toEpochMillis(thread.settledAt), activityAt);
        const settledDays = settledFor === null ? null : Math.floor(settledFor / DAY_MS);
        const botIdleDays = originalSettings.worktreeSettledAfterDays ?? originalSettings.worktreeAfterDays ?? 7;
        if (botWorktree) {
          if (group.some((member) => member.pinnedAt != null)) return keep("retained by the user");
          if (settledDays === null || settledDays < botIdleDays)
            return keep(`project bot worktree is within its ${botIdleDays}-day retention period`);
        }
        const checkLocalIntegration = () => git.execute({
          operation: "StorageCleanup.verifyProjectBotIntegration",
          cwd: project.workspaceRoot,
          args: ["merge-base", "--is-ancestor", head.commitSha, "HEAD"],
          allowNonZeroExit: true,
        });
        const locallyIntegrated = botWorktree && (yield* checkLocalIntegration()).exitCode === 0;
        const settled =
          settledFor !== null &&
          settings.worktreeSettledAfterDays !== null &&
          settledFor >= settings.worktreeSettledAfterDays * DAY_MS;
        let eligible = locallyIntegrated || (!botWorktree && (Boolean(target) || deleted || old || settled));
        let removalReason = locallyIntegrated ? "integrated project bot worktree passed its retention period" :
          target ? "delivered checkout closed out" : deleted
          ? "thread was deleted"
          : old
            ? `inactive for ${Math.floor((now - activityAt) / DAY_MS)} days`
            : `settled for ${settledDays} days`;
        // A project without a remote has nothing to merge into: those rules simply do not apply
        // (as in T3 Code), rather than failing the sweep for every worktree in it.
        const hasRemote =
          !eligible &&
          (settings.worktreeUnchanged || settings.worktreeOnMerge) &&
          (yield* git.execute({
            operation: "StorageCleanup.listRemotes",
            cwd: path.resolve(project.workspaceRoot),
            args: ["remote"],
          })).stdout.trim() !== "";
        if (!eligible && (settings.worktreeUnchanged || settings.worktreeOnMerge) && hasRemote) {
          const repositoryCwd = path.resolve(project.workspaceRoot);
          const remote = yield* git.resolvePrimaryRemoteName(repositoryCwd);
          const branch = yield* git.resolveDefaultBranchName(repositoryCwd, remote);
          if (branch === null) return keep("default branch is unavailable");
          const defaultRef = `refs/remotes/${remote}/${branch}`;
          const refreshed = refreshedDefaultRefs.get(repositoryCwd) ?? new Set<string>();
          if (!refreshed.has(defaultRef)) {
            yield* git.fetchRemoteTrackingBranch({
              cwd: repositoryCwd,
              remoteName: remote,
              remoteBranch: branch,
            });
            refreshed.add(defaultRef);
            refreshedDefaultRefs.set(repositoryCwd, refreshed);
          }
          const base = yield* git.resolveCommit({
            cwd: worktreePath,
            revision: defaultRef,
          });
          const ancestor = yield* git.execute({
            operation: "StorageCleanup.integratedBranch",
            cwd: worktreePath,
            args: ["merge-base", "--is-ancestor", head.commitSha, base.commitSha],
            allowNonZeroExit: true,
          });
          const integrated = ancestor.exitCode === 0;
          eligible = integrated && settings.worktreeUnchanged;
          if (eligible) removalReason = "no commits beyond the default branch";
          if (!eligible && settings.worktreeOnMerge && thread.branch !== null) {
            const pullRequest = yield* gitManager.branchPullRequest(
              { cwd: worktreePath, branch: thread.branch },
              { refresh: true },
            );
            eligible = storageCleanupPullRequestMerged(pullRequest, {
              branch: thread.branch,
              defaultBranch: branch,
              headSha: head.commitSha,
              integrated,
            });
            if (eligible) removalReason = "pull request was merged";
          }
        }
        if (!eligible)
          return keep(
            botWorktree
              ? "no verified integrated project bot work"
              : !deleted && settings.worktreeAfterDays !== null
              ? `inactive for ${Math.floor((now - activityAt) / DAY_MS)} of ${settings.worktreeAfterDays} days`
              : settings.worktreeSettledAfterDays !== null
                ? settledFor === null
                  ? "not settled"
                  : `settled for ${settledDays} of ${settings.worktreeSettledAfterDays} days`
                : settings.worktreeOnMerge
                  ? "not merged"
                  : "has commits beyond the default branch",
          );
        // Threads, queued deletion work and provider sessions as they are now, so a
        // queued turn, resumed session or new thread sharing this path cancels
        // the removal. Read only this path's threads: a full snapshot per
        // worktree takes seconds on large databases.
        const blockedSinceCheck = Effect.fnUntraced(function* () {
          const latestProjects = yield* projectStore.listShells();
          if (yield* containsProjectRoot(worktreePath, [project, ...latestProjects]))
            return "contains a project checkout";
          const latest = (yield* projections.getThreadWorktreePaths()).filter(
            (entry) => path.resolve(entry.worktreePath) === worktreePath,
          );
          if (hasTerminal(worktreePath)) return "open terminal";
          if (deleted) {
            if (
              latest.length > 0 ||
              !resolveWorktreeCleanup(yield* settingsService.getSettings, thread.projectId)
                .worktreeOnDelete
            )
              return "thread or cleanup settings changed since check";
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
              (!target && (latestOwner?.id !== thread.id || latestOwner?.branch !== thread.branch)) ||
              latestGroup.some((shell) => {
                const previous = group.find((member) => member.id === shell.id);
                return (
                  previous === undefined ||
                  shell.branch !== thread.branch ||
                  !Equal.equals(shell.settledAt, previous.settledAt) ||
                  ((botWorktree || projectBotCleanup) && shell.pinnedAt != null) ||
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
        const blockedWhileMeasuring = yield* blockedSinceCheck();
        if (blockedWhileMeasuring !== null) return keep(blockedWhileMeasuring);
        if (yield* branchChanged(worktreePath, thread.branch))
          return keep("repository or branch changed since check");
        if (
          (yield* git.resolveCommit({ cwd: worktreePath, revision: "HEAD" })).commitSha !==
          head.commitSha
        )
          return keep("commit changed since check");
        const finalChanges = target?.discardLocalChanges ? null : yield* localChangesReason(worktreePath, settings, Boolean(target));
        if (finalChanges !== null) return keep(finalChanges);
        if (locallyIntegrated && (yield* checkLocalIntegration()).exitCode !== 0)
          return keep("project integration checkout changed since check");
        if (projectBotCleanup && !(yield* checkProjectBotDelivery()))
          return keep("verified integration checkpoint changed since check");
        const currentRules = resolveWorktreeCleanup(
          yield* settingsService.getSettings,
          thread.projectId,
        );
        const current = target || botWorktree ? managedWorktreeRules(currentRules) : currentRules;
        if (
          Object.keys(settings).some(
            (key) =>
              current[key as keyof typeof settings] !== settings[key as keyof typeof settings],
          )
        )
          return keep("settings changed since check");
        if (settings.worktreeKeepWhen === "tracked-changes")
          yield* cleanupGit(worktreePath, ["clean", "-ffdx"], "git clean");
        if (projectBotCleanup) removalReason = "integrated project bot worktree removed";
        if (target && journalPath) {
          const repository = yield* git.execute({
            operation: "StorageCleanup.recordRepository",
            cwd: project.workspaceRoot,
            args: ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          });
          yield* saveJournal({ target, workspaceRoot: project.workspaceRoot, commonDir: repository.stdout.trim() });
        }
        yield* cleanupGit(
          project.workspaceRoot,
          ["-c", "status.showUntrackedFiles=normal", "worktree", "remove", ...(target?.discardLocalChanges ? ["--force"] : []), "--", worktreePath],
          "git worktree remove",
        );
        if (target && journalPath) {
          const saved = JSON.parse(yield* fs.readFileString(journalPath));
          const reason = yield* finalize(project.workspaceRoot, saved.commonDir);
          if (reason)
            return keep(`worktree removed; ${reason}`);
          removalReason = target.discardLocalChanges ? `delivered checkout and authorized local files removed; ${mainOutcome()}` : `delivered checkout closed out; ${mainOutcome()}`;
        }
        entries.push({ ...entry, outcome: "removed", reason: sentence(removalReason), bytes });
        yield* gitManager.invalidateStatus(project.workspaceRoot);
        // Automatic retention sweeps preserve resumable bindings. Explicit closeout above
        // releases only its exact inactive owners, retaining their conversation history.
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
  ) {
    const now = yield* Clock.currentTimeMillis;
    const serverSettings = yield* settingsService.getSettings;
    const settings = serverSettings.storageCleanup;
    const entries: StorageCleanupReportEntry[] = [];
    yield* cleanWorktrees(serverSettings, now, entries, target, scopeProjectId).pipe(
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
    yield* SubscriptionRef.set(reportRef, latestReport);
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
    runProject: projectId => sweep("manual", undefined, projectId),
    latestReport: SubscriptionRef.get(reportRef),
    reports: SubscriptionRef.changes(reportRef),
    drain: worker.drain,
  });
});

export const layer = Layer.effect(StorageCleanup, make);
