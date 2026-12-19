import * as NodeServices from "@t3tools/shared/nodeServices";
import * as Effect from "effect/Effect";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import {
  GitCommandError,
  OrchestrationV2AppThreadJson,
  DEFAULT_SERVER_SETTINGS,
  StorageCleanupReport,
  type WorktreeKeepWhen,
  type StorageCleanupSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ServerConfig from "./config.ts";
import * as StorageCleanup from "./storageCleanup.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as GitManager from "./git/GitManager.ts";
import * as Settings from "./serverSettings.ts";
import * as ProjectionStore from "./orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "./orchestration-v2/ProviderSessionManager.ts";
import * as ProjectStore from "./orchestration-v2/ProjectStore.ts";
import * as Orchestrator from "./orchestration-v2/Orchestrator.ts";
import * as TerminalManager from "./terminal/Manager.ts";
import { CodexProviderCapabilitiesV2 } from "./orchestration-v2/Adapters/CodexAdapterV2.ts";
import { ServerActivation } from "./serverActivation.ts";
import { writeManagedWorktreeOwner } from "./workspace/managedWorktreeOwner.ts";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, ProviderSessionId, RunId, RuntimeRequestId, ThreadId, type OrchestrationV2DomainEvent, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import {
  storageCleanupActivityAt,
  storageCleanupThreadIdle,
} from "./storageCleanup.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const encodeDeletedOwner = Schema.encodeSync(OrchestrationV2AppThreadJson);
const decodeCleanupReport = Schema.decodeSync(StorageCleanupReport);

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

function shell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

describe("V2 storage cleanup eligibility", () => {
  const candidate = () => shell({ branch: "feature", worktreePath: "/worktrees/feature" });

  it("allows an idle worktree and rejects the project checkout", () => {
    expect(storageCleanupThreadIdle(candidate(), NOW_MS)).toBe(true);
    expect(storageCleanupThreadIdle(shell(), NOW_MS)).toBe(false);
  });

  it.each(["running", "starting", "preparing", "waiting", "queued"] as const)(
    "retains a worktree while its thread is %s",
    (status) => {
      expect(storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS)).toBe(false);
    },
  );

  it.each(["idle", "completed", "interrupted", "failed", "cancelled", "rolled_back"] as const)(
    "allows cleanup once its thread is %s",
    (status) => {
      expect(storageCleanupThreadIdle(candidateWithStatus(status), NOW_MS)).toBe(true);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while background work is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingBackgroundTasks: [{ taskId: "task-1", kind: "command" }],
          },
          NOW_MS,
        ),
      ).toBe(false);
    },
  );

  it.each(["completed", "interrupted", "cancelled", "rolled_back"] as const)(
    "retains %s while a runtime request is pending",
    (status) => {
      expect(
        storageCleanupThreadIdle(
          {
            ...candidateWithStatus(status),
            pendingRuntimeRequest: {
              id: RuntimeRequestId.make("request-1"),
              kind: "command",
              createdAt: at(0),
            },
          },
          NOW_MS,
        ),
      ).toBe(false);
    },
  );

  it("retains an active run even if the shell status is idle", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), activeRunId: RunId.make("run") }, NOW_MS),
    ).toBe(false);
  });

  it("retains a queued prompt before the new run has been projected", () => {
    expect(
      storageCleanupThreadIdle({ ...candidate(), latestUserMessageAt: at(-1_000) }, NOW_MS),
    ).toBe(false);
  });

  it("uses V2 run activity instead of metadata refreshes for retention", () => {
    const thread = candidate();
    const runTime = at(-3 * DAY_MS);
    expect(
      storageCleanupActivityAt({ ...thread, latestRunCompletedAt: runTime, updatedAt: at(0) }),
    ).toBe(DateTime.toEpochMillis(runTime));
  });

  function candidateWithStatus(status: OrchestrationV2ThreadShell["status"]) {
    return { ...candidate(), status };
  }
});

const cleanupFixture = (
  storageCleanup: StorageCleanupSettings = {
    ...DEFAULT_SERVER_SETTINGS.storageCleanup,
    worktreeAfterDays: 8,
    worktreeOnDelete: true,
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const repo = yield* fs.makeTempDirectoryScoped({ prefix: "cleanup-repo-" });
    const command = (cwd: string, args: string[]) =>
      git.execute({ operation: "cleanup-test", cwd, args });
    yield* command(repo, ["init", "-b", "main"]);
    yield* command(repo, ["config", "user.email", "cleanup@example.test"]);
    yield* command(repo, ["config", "user.name", "Cleanup test"]);
    yield* fs.writeFileString(`${repo}/tracked.txt`, "original\n");
    yield* fs.writeFileString(`${repo}/.gitignore`, ".env\ndist/\nnode_modules/\n");
    yield* command(repo, ["add", "."]);
    yield* command(repo, ["commit", "-m", "initial"]);
    yield* fs.makeDirectory(config.worktreesDir, { recursive: true });
    const worktree = `${config.worktreesDir}/feature`;
    yield* command(repo, ["worktree", "add", "-b", "feature", worktree]);
    const stamp = writeManagedWorktreeOwner(
      (args) => command(worktree, args).pipe(Effect.map((result) => result.stdout.trim())),
      { projectId: "project-1", threadId: "thread-1", branch: "feature", unpublishedOrigin: null },
    );
    yield* stamp;
    let deletedOwner: OrchestrationV2ThreadShell | null = null;
    let deletionPending = false;
    let settings: import("@t3tools/contracts").ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      storageCleanup,
    };
    let threads = [shell({ branch: "feature", worktreePath: worktree })];
    let storedWorktreePaths: string[] = [worktree];
    let projectRoots = [repo];
    let editBeforeRemoval: string | null = null;
    let switchBeforeRemoval: string | null = null;
    let moveRefBeforeDeletion = false;
    let failBranchOnce = false;
    let openSessionCwd: string | null = null;
    let sessionLive = true;
    let commitDeliveries: { headSha: string; mergeCommitSha: string; baseRefName: string }[] = [];
    let fullStatusCalls = 0;
    let snapshotReads = 0;
    let events: Stream.Stream<OrchestrationV2DomainEvent> = Stream.empty;
    const activated = yield* Deferred.make<void>();
    const context = yield* Layer.build(StorageCleanup.layer).pipe(
      Effect.provideService(GitVcsDriver.GitVcsDriver, {
        ...git,
        deleteLocalBranch: (input) => Effect.gen(function* () {
          if (failBranchOnce) {
              failBranchOnce = false;
              return yield* Effect.fail(
                new GitCommandError({
                  operation: "test",
                  command: "git update-ref",
                  cwd: repo,
                  detail: "injected branch failure",
                }),
              );
            }
            if (moveRefBeforeDeletion) {
            const changed = (yield* command(repo, ["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "concurrent commit"])).stdout.trim();
            yield* command(repo, ["update-ref", `refs/heads/${input.refName}`, changed]);
          }
          return yield* git.deleteLocalBranch(input);
        }),
        execute: (input) =>
          Effect.gen(function* () {
            if (input.args[0] === "worktree" && input.args[1] === "move" && input.args[3] === worktree) {
              if (editBeforeRemoval)
                yield* fs.writeFileString(`${worktree}/${editBeforeRemoval}`, "late edit\n");
              if (switchBeforeRemoval)
                yield* command(worktree, ["switch", switchBeforeRemoval]);
            }
            return yield* git.execute(input);
          }),
        statusDetailsLocal: (...args) => {
          fullStatusCalls++;
          return git.statusDetailsLocal(...args);
        },
      }),
      Effect.provideService(Settings.ServerSettingsService, {
        getSettings: Effect.sync(() => settings),
        subscribeChanges: Effect.succeed(Stream.empty),
      } as unknown as Settings.ServerSettingsService["Service"]),
      Effect.provideService(ProjectStore.ProjectStoreV2, {
        list: () => Effect.sync(() => projectRoots.map((workspaceRoot) => ({ workspaceRoot }))),
        listShells: () =>
          Effect.sync(() =>
            projectRoots.map((workspaceRoot, index) => ({
              id: ProjectId.make(`project-${index + 1}`),
              workspaceRoot,
            })),
          ),
      } as unknown as ProjectStore.ProjectStoreV2["Service"]),
      Effect.provideService(ProjectionStore.ProjectionStoreV2, {
        getShellSnapshot: (input?: { location?: string }) =>
          Effect.sync(() => {
            snapshotReads++;
            return { threads: input?.location === "archive" ? [] : threads };
          }),
        getThreadWorktreePaths: () =>
          Effect.sync(() =>
            threads.flatMap((thread) =>
              thread.worktreePath === null
                ? []
                : [{ threadId: thread.id, worktreePath: thread.worktreePath }],
            ),
          ),
        getThreadRecords: () => Effect.sync(() => ({ thread: deletedOwner })),
        getThreadShell: (threadId: ThreadId) =>
          Effect.sync(() => threads.find((thread) => thread.id === threadId) ?? null),
        getThreadProviderContext: () => Effect.sync(() => ({ providerSessions: openSessionCwd
          ? [{ id: ProviderSessionId.make("session-1"), cwd: openSessionCwd }] : [] })),
      } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
      Effect.provideService(ProviderSessionManager.ProviderSessionManagerV2, {
        isLive: () => Effect.sync(() => sessionLive),
        detach: () => Effect.sync(() => { sessionLive = false; }),
      } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
      Effect.provideService(Orchestrator.OrchestratorV2, {
        streamDomainEvents: Stream.suspend(() => events),
        dispatch: (input: { threadId: ThreadId; expectedWorktreePath: string; expectedBranch: string; expectedIdle: boolean; worktreePath: null; branch: null;
        }) => Effect.sync(() => {
          const thread = threads.find((thread) => thread.id === input.threadId)!;
          expect(input.expectedIdle).toBe(true);
          expect(thread.worktreePath).toBe(input.expectedWorktreePath);
          expect(thread.branch).toBe(input.expectedBranch);
          threads = threads.map((thread) => thread.id === input.threadId ? { ...thread, worktreePath: null, branch: null } : thread);
          return { sequence: 1 };
        }),
      } as unknown as Orchestrator.OrchestratorV2["Service"]),
      Effect.provideService(SqlClient.SqlClient, ((strings: TemplateStringsArray) =>
        Effect.sync(() =>
          strings.join("").includes("WHERE t.deleted_at IS NOT NULL") && deletedOwner
            ? [{ payload_json: JSON.stringify(encodeDeletedOwner({ ...deletedOwner, lastVisitedAt: deletedOwner.lastVisitedAt ?? null })), workspaceRoot: repo }]
            : strings.join("").includes("FROM orchestration_v2_effect_outbox") && deletionPending ? [{}]
            : openSessionCwd !== null && strings.join("").includes("projection_provider_sessions")
            ? [
                {
                  payload_json: JSON.stringify({
                    id: "session-1",
                    driver: "codex",
                    providerInstanceId: "codex",
                    status: "ready",
                    cwd: openSessionCwd,
                    model: null,
                    capabilities: CodexProviderCapabilitiesV2,
                    createdAt: "2026-06-01T12:00:00.000Z",
                    updatedAt: "2026-06-01T12:00:00.000Z",
                    lastError: null,
                  }),
                },
              ]
            : strings.join("").includes('AS "worktreePath"')
              ? [
                  ...threads.flatMap((thread) => thread.worktreePath ?? []),
                  ...storedWorktreePaths,
                ].map((worktreePath) => ({ worktreePath }))
              : [],
        )) as unknown as SqlClient.SqlClient),
      Effect.provideService(GitManager.GitManager, {
        invalidateStatus: () => Effect.void,
        mergedPullRequestsForCommit: () => Effect.sync(() => commitDeliveries),
      } as unknown as GitManager.GitManager["Service"]),
      Effect.provideService(TerminalManager.TerminalManager, {
        subscribeMetadata: () => Effect.succeed(() => {}),
      } as unknown as TerminalManager.TerminalManager["Service"]),
      Effect.provideService(ServerActivation, Deferred.await(activated)),
    );
    return {
      service: Context.get(context, StorageCleanup.StorageCleanup),
      completedTarget: Effect.gen(function* () {
        const owner = shell({ branch: "feature", worktreePath: worktree, status: "completed" });
        threads = [owner];
        yield* command(repo, ["remote", "add", "origin", repo]);
        yield* command(repo, ["fetch", "origin", "main"]);
        yield* command(repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
        const head = (yield* command(repo, ["rev-parse", "HEAD"])).stdout.trim();
        return { projectId: owner.projectId, path: worktree, branch: "feature",
          expectedHead: head, deliveredCommit: head, threadIds: [owner.id] as [ThreadId] };
      }),
      deleteOwner: (pending: boolean) => {
        deletedOwner ??= { ...threads[0]!, deletedAt: at(0) };
        deletionPending = pending;
        threads = [];
      },
      clearOwnership: Effect.gen(function* () {
        const admin = (yield* command(worktree, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
        yield* fs.remove(`${admin}/tot-managed-owner.json`);
      }),
      repo,
      thread: (id: ThreadId) => threads.find((thread) => thread.id === id),
      editBeforeRemoval: (file = "tracked.txt") => {
        editBeforeRemoval = file;
      },
      switchBeforeRemoval: (branch: string) => { switchBeforeRemoval = branch; },
      moveRefBeforeDeletion: () => { moveRefBeforeDeletion = true;
      },
      failBranchOnce: () => {
        failBranchOnce = true; },
      setCommitDeliveries: (value: typeof commitDeliveries) => { commitDeliveries = value; },
      fs,
      worktree,
      config,
      command,
      enableFiles: () => {
        settings = {
          ...settings,
          storageCleanup: {
            ...settings.storageCleanup,
            browserArtifactsAfterDays: 8,
            logsAfterDays: 8,
          },
        };
      },
      setSettings: (next: Partial<typeof settings>) => {
        settings = { ...settings, ...next };
      },
      setPolicy: (worktreeKeepWhen: WorktreeKeepWhen) => {
        settings = {
          ...settings,
          storageCleanup: { ...settings.storageCleanup, worktreeKeepWhen },
        };
      },
      disable: () => {
        settings = {
          ...settings,
          storageCleanup: {
            ...settings.storageCleanup,
            worktreeAfterDays: null,
            worktreeOnDelete: false,
            // On by default in Tot; "every rule off" includes it.
            worktreeOnMerge: false,
          },
        };
      },
      setThreads: (next: typeof threads) => {
        threads = next;
      },
      setStoredWorktreePaths: (paths: string[]) => {
        storedWorktreePaths = paths;
      },
      setProjectRoots: (roots: string[]) => {
        projectRoots = roots;
      },
      setSessionLive: (live: boolean) => {
        sessionLive = live;
      },
      setOpenSessionCwd: (cwd: string | null) => {
        openSessionCwd = cwd;
      },
      fullStatusCalls: () => fullStatusCalls,
      snapshotReads: () => snapshotReads,
      activate: (domainEvents: Stream.Stream<OrchestrationV2DomainEvent>) => {
        events = domainEvents;
        return Deferred.succeed(activated, undefined);
      },
    };
  });
const pausedMeasurementFixture = (storageCleanup?: StorageCleanupSettings) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const measuring = yield* Deferred.make<void>();
    const resume = yield* Deferred.make<void>();
    let measuredPath: string | undefined;
    const fixture = yield* cleanupFixture(storageCleanup).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        readDirectory: (directory, options) =>
          Effect.gen(function* () {
            if (directory === measuredPath) {
              yield* Deferred.succeed(measuring, undefined);
              yield* Deferred.await(resume);
            }
            return yield* fs.readDirectory(directory, options);
          }),
      }),
    );
    measuredPath = yield* fs.realPath(fixture.worktree);
    return { ...fixture, measuring, resume };
  });
const cleanupTestLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "storage-cleanup-" })),
  Layer.provideMerge(NodeServices.layer),
);
const runCleanupTest = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | FileSystem.FileSystem
    | ServerConfig.ServerConfig
    | GitVcsDriver.GitVcsDriver
    | Path.Path
    | Scope.Scope
  >,
) => effect.pipe(Effect.provide(cleanupTestLayer), Effect.scoped);

it.live("retention keeps a clean inactive checkout even when an age or delete setting would remove it", () =>
  runCleanupTest(Effect.gen(function* () {
    const f = yield* cleanupFixture();
    yield* f.completedTarget;
    f.deleteOwner(false);
    const report = yield* f.service.runNow;
    expect(report.entries[0]).toMatchObject({
      outcome: "kept", reason: "Requires a verified Tot worker closeout",
    });
    expect(yield* f.fs.exists(f.worktree)).toBe(true);
  })),
);

describe("orphan worktree reports", () => {
  it.live("keeps orphan results visible when thread results fill the report", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads(
          Array.from({ length: 205 }, (_, index) =>
            shell({
              id: ThreadId.make(`busy-${index}`),
              branch: "busy",
              worktreePath: `${fixture.config.worktreesDir}/busy-${index}`,
              status: "running",
            }),
          ),
        );
        for (let index = 0; index < 205; index++) {
          yield* fixture.fs.makeDirectory(`${fixture.config.worktreesDir}/busy-${index}`);
        }
        const orphans = ["one", "two"].map(
          (name) => `${fixture.config.worktreesDir}/repository/${name}`,
        );
        for (const orphan of orphans) {
          yield* fixture.fs.makeDirectory(orphan, { recursive: true });
          yield* fixture.fs.utimes(orphan, 1, 1);
        }
        const report = yield* fixture.service.runNow;
        expect(report.entries).toHaveLength(200);
        expect(
          report.entries
            .slice(0, 2)
            .map((entry) => entry.path)
            .sort(),
        ).toEqual(orphans);
        expect(report.counts).toEqual({ removed: 0, kept: 207, failed: 0 });
        expect(report.omittedCount).toBe(7);
      }),
    ),
  );

  it.live.each(["canonical", "win32", "linux"] as const)(
    "skips an ancestor of a referenced thread worktree (%s)",
    (platform) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform === "win32" ? "win32" : "linux"),
          );
          fixture.setThreads([]);
          const ancestor = `${fixture.config.worktreesDir}/repository/stack`;
          const worktree = `${ancestor}/feature`;
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "nested", worktree]);
          const alias = `${fixture.repo}/alias`;
          if (platform === "canonical") yield* fixture.fs.symlink(worktree, alias);
          fixture.setStoredWorktreePaths([
            platform === "canonical"
              ? alias
              : platform === "win32"
                ? worktree.toUpperCase()
                : worktree,
          ]);
          yield* fixture.fs.utimes(ancestor, 1, 1);
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(worktree)).toBe(true);
        }),
      ),
  );

  it.live("waits an hour before reporting a folder without a thread row", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const folder = `${fixture.config.worktreesDir}/review-guide-123/checkout`;
        yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "review", folder]);
        expect((yield* fixture.service.runNow).entries).toEqual([]);
        yield* fixture.fs.utimes(folder, 1, 1);
        expect((yield* fixture.service.runNow).entries).toEqual([
          expect.objectContaining({
            path: folder,
            outcome: "kept",
            reason: "No thread uses this worktree",
          }),
        ]);
        expect(yield* fixture.fs.exists(`${folder}/tracked.txt`)).toBe(true);
      }),
    ),
  );

  it.live("continues reporting when a project root cannot be probed", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const loop = `${fixture.repo}/loop`;
        yield* fixture.fs.symlink(loop, loop);
        fixture.setProjectRoots([fixture.repo, loop]);
        const orphan = `${fixture.config.worktreesDir}/repository/orphan`;
        yield* fixture.fs.makeDirectory(orphan, { recursive: true });
        yield* fixture.fs.utimes(orphan, 1, 1);
        expect((yield* fixture.service.runNow).entries).toEqual([
          expect.objectContaining({ path: orphan, outcome: "kept", bytes: 0 }),
        ]);
      }),
    ),
  );

  it.effect.each(["walk-timeout", "sweep-budget"] as const)(
    "caches walk timeouts and retries budget-cut orphan sizes (%s)",
    (limit) =>
      runCleanupTest(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW_MS);
          const fs = yield* FileSystem.FileSystem;
          const measuring = yield* Deferred.make<void>();
          let orphan = "";
          let walks = 0;
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              readDirectory: (directory, options) =>
                Effect.gen(function* () {
                  if (directory.endsWith("/repository") && walks === 0)
                    yield* TestClock.adjust("1 second");
                  if (directory === orphan) {
                    walks++;
                    if (limit === "walk-timeout" || walks === 1) {
                      yield* Deferred.succeed(measuring, undefined);
                      return yield* Effect.never;
                    }
                  }
                  return (yield* fs.readDirectory(directory, options)).sort();
                }),
            }),
          );
          fixture.setThreads([]);
          orphan = `${fixture.config.worktreesDir}/repository/orphan`;
          yield* fs.makeDirectory(orphan, { recursive: true });
          yield* fs.writeFileString(`${orphan}/file`, "x");
          yield* fs.utimes(orphan, 1, 1);
          const later = `${fixture.config.worktreesDir}/repository/z-later`;
          yield* fs.makeDirectory(later);
          yield* fs.utimes(later, 1, 1);
          if (limit === "sweep-budget") {
            const first = `${fixture.config.worktreesDir}/repository/a-first`;
            yield* fs.makeDirectory(first);
            yield* fs.utimes(first, 1, 1);
          }
          const orphanEntry = (report: StorageCleanupReport) =>
            report.entries.find((entry) => entry.path === orphan);
          const sweep = yield* fixture.service.runNow.pipe(Effect.forkChild);
          yield* Deferred.await(measuring);
          yield* TestClock.adjust(limit === "walk-timeout" ? "30 seconds" : "29 seconds");
          const firstReport = yield* Fiber.join(sweep);
          expect(orphanEntry(firstReport)?.bytes).toBeNull();
          expect(firstReport.entries.find((entry) => entry.path === later)?.bytes).toBeNull();
          const nextReport = yield* fixture.service.runNow;
          expect(orphanEntry(nextReport)?.bytes).toBe(limit === "walk-timeout" ? null : 1);
          expect(nextReport.entries.find((entry) => entry.path === later)?.bytes).toBe(0);
          yield* fs.writeFileString(`${orphan}/file`, "changed");
          expect(orphanEntry(yield* fixture.service.runNow)?.bytes).toBe(
            limit === "walk-timeout" ? null : 1,
          );
          expect(walks).toBe(limit === "walk-timeout" ? 1 : 2);
          if (limit === "walk-timeout") return;
          fixture.setStoredWorktreePaths([orphan]);
          expect(orphanEntry(yield* fixture.service.runNow)).toBeUndefined();
          fixture.setStoredWorktreePaths([]);
          expect(orphanEntry(yield* fixture.service.runNow)?.bytes).toBe(7);
          expect(walks).toBe(3);
        }),
      ),
  );

  it.live.each(["nested", "direct"] as const)(
    "reports a linked orphan's size without removing its files (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const orphan = `${fixture.config.worktreesDir}/${location === "nested" ? "repository/" : ""}orphan`;
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "orphan", orphan]);
          const sizes = yield* Effect.forEach(yield* fixture.fs.readDirectory(orphan), (name) =>
            fixture.fs.stat(`${orphan}/${name}`).pipe(Effect.map((stat) => Number(stat.size))),
          );
          const outside = yield* fixture.fs.makeTempDirectoryScoped();
          yield* fixture.fs.writeFileString(`${outside}/external`, "outside data");
          yield* fixture.fs.symlink(outside, `${orphan}/linked-directory`);
          yield* fixture.fs.symlink(`${outside}/missing`, `${orphan}/dangling-link`);
          yield* fixture.fs.utimes(orphan, 1, 1);
          const report = yield* fixture.service.runNow;
          expect(report.entries).toEqual([
            {
              kind: "worktree",
              outcome: "kept",
              reason: "No thread uses this worktree",
              path: orphan,
              threadId: null,
              threadTitle: null,
              bytes: sizes.reduce((sum, size) => sum + size, 0),
              files: null,
            },
          ]);
          expect(report.bytesFreed).toBe(0);
          expect(yield* fixture.fs.readFileString(`${orphan}/tracked.txt`)).toBe("original\n");
          expect(yield* fixture.fs.readFileString(`${outside}/external`)).toBe("outside data");
          expect(
            (yield* fixture.command(orphan, ["rev-parse", "--is-inside-work-tree"])).stdout.trim(),
          ).toBe("true");
        }),
      ),
  );

  it.live.each(["active", "outside-active-snapshot"] as const)(
    "does not report a folder referenced by a thread (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          const worktreePath = `${fixture.config.worktreesDir}/repository/referenced`;
          yield* fixture.command(fixture.repo, [
            "worktree",
            "add",
            "-b",
            "referenced",
            worktreePath,
          ]);
          fixture.setThreads(
            location === "active"
              ? [shell({ branch: "referenced", worktreePath, status: "running" })]
              : [],
          );
          if (location !== "active")
            fixture.setStoredWorktreePaths([fixture.worktree, worktreePath]);
          yield* fixture.fs.utimes(worktreePath, 1, 1);
          const report = yield* fixture.service.runNow;
          expect(report.entries.filter((entry) => entry.threadId === null)).toEqual([]);
          expect(yield* fixture.fs.exists(worktreePath)).toBe(true);
        }),
      ),
  );

  it.live.each(["exact", "nested", "symlink"] as const)(
    "does not report a folder containing a project checkout (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const worktreePath = `${fixture.config.worktreesDir}/repository/project-checkout`;
          yield* fixture.fs.makeDirectory(`${worktreePath}/nested`, { recursive: true });
          const alias = `${fixture.repo}/alias`;
          if (location === "symlink") yield* fixture.fs.symlink(`${worktreePath}/nested`, alias);
          fixture.setProjectRoots([
            fixture.repo,
            location === "exact"
              ? worktreePath
              : location === "nested"
                ? `${worktreePath}/nested`
                : alias,
          ]);
          yield* fixture.fs.utimes(worktreePath, 1, 1);
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(worktreePath)).toBe(true);
        }),
      ),
  );

  it.live.each(["exact", "contains", "symlink"] as const)(
    "does not report project internals under a custom managed root (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture();
          fixture.setThreads([]);
          const source = `${fixture.repo}/src`;
          yield* fixture.fs.makeDirectory(`${source}/nested/deep`, { recursive: true });
          const alias = `${fixture.config.worktreesDir}/project-alias`;
          if (location === "symlink") {
            yield* fixture.fs.symlink(fixture.repo, alias);
            fixture.setProjectRoots([alias]);
          }
          if (location === "contains") fixture.setProjectRoots([fixture.repo, `${source}/nested`]);
          fixture.setSettings({
            worktreesDirectory: location === "contains" ? source : fixture.repo,
          });
          expect((yield* fixture.service.runNow).entries).toEqual([]);
          expect(yield* fixture.fs.exists(`${source}/nested/deep`)).toBe(true);
        }),
      ),
  );

  it.live.each(["direct", "symlink"] as const)(
    "reports an orphan under a managed root inside a project (%s)",
    (location) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const walked: string[] = [];
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(FileSystem.FileSystem, {
              ...fs,
              readDirectory: (directory, options) => {
                walked.push(directory);
                return fs.readDirectory(directory, options);
              },
            }),
          );
          fixture.setThreads([]);
          const root = `${fixture.repo}/.worktrees`;
          const orphan = `${root}/repository/orphan`;
          const source = `${fixture.repo}/src`;
          yield* fs.makeDirectory(`${source}/nested/deep`, { recursive: true });
          yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "orphan", orphan]);
          if (location === "symlink") {
            const alias = `${fixture.config.worktreesDir}/project-alias`;
            yield* fs.symlink(fixture.repo, alias);
            fixture.setProjectRoots([alias]);
          }
          fixture.setSettings({ worktreesDirectory: root });
          yield* fs.utimes(orphan, 1, 1);
          const report = yield* fixture.service.runNow;
          expect(report.entries).toEqual([
            expect.objectContaining({
              path: orphan,
              outcome: "kept",
              reason: "No thread uses this worktree",
            }),
          ]);
          expect(walked.some((directory) => directory.startsWith(source))).toBe(false);
          expect(yield* fs.readFileString(`${orphan}/tracked.txt`)).toBe("original\n");
        }),
      ),
  );

  it.live("reports an orphan containing a removed project checkout", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const orphan = `${fixture.config.worktreesDir}/repository/orphan`;
        const removed = `${orphan}/removed-checkout`;
        yield* fixture.command(fixture.repo, ["worktree", "add", "-b", "orphan", orphan]);
        yield* fixture.fs.makeDirectory(removed);
        yield* fixture.fs.remove(removed, { recursive: true });
        fixture.setProjectRoots([fixture.repo, removed]);
        yield* fixture.fs.utimes(orphan, 1, 1);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([
          expect.objectContaining({
            path: orphan,
            outcome: "kept",
            reason: "No thread uses this worktree",
          }),
        ]);
        expect(yield* fixture.fs.readFileString(`${orphan}/tracked.txt`)).toBe("original\n");
      }),
    ),
  );

  it.live("skips project workspace internals while reporting a real orphan sibling", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const project = `${fixture.config.worktreesDir}/project-checkout`;
        const orphan = `${fixture.config.worktreesDir}/repository/orphan`;
        yield* fixture.fs.makeDirectory(`${project}/src/nested`, { recursive: true });
        yield* fixture.fs.makeDirectory(orphan, { recursive: true });
        yield* fixture.fs.writeFileString(`${orphan}/file`, "x");
        fixture.setProjectRoots([fixture.repo, project]);
        yield* fixture.fs.utimes(orphan, 1, 1);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([
          expect.objectContaining({ path: orphan, outcome: "kept", bytes: 1 }),
        ]);
        expect(yield* fixture.fs.exists(`${project}/src/nested`)).toBe(true);
        expect(yield* fixture.fs.exists(orphan)).toBe(true);
      }),
    ),
  );

  it.live("skips symbolic links at both directory levels and disabled cleanup", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const outside = yield* fixture.fs.makeTempDirectoryScoped();
        yield* fixture.fs.makeDirectory(`${outside}/checkout`);
        const projectDirectory = `${fixture.config.worktreesDir}/repository`;
        yield* fixture.fs.makeDirectory(projectDirectory);
        yield* fixture.fs.symlink(outside, `${fixture.config.worktreesDir}/linked-project`);
        yield* fixture.fs.symlink(`${outside}/checkout`, `${projectDirectory}/linked-checkout`);
        yield* fixture.fs.symlink(`${outside}/missing`, `${projectDirectory}/dangling-link`);
        expect((yield* fixture.service.runNow).entries).toEqual([]);
        const orphan = `${projectDirectory}/orphan`;
        yield* fixture.fs.makeDirectory(orphan);
        fixture.disable();
        expect((yield* fixture.service.runNow).entries).toEqual([]);
        expect(yield* fixture.fs.exists(orphan)).toBe(true);
      }),
    ),
  );

  it.live("reports ordinary folders with an honest reason and keeps their files", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const folder = `${fixture.config.worktreesDir}/repository/leftover`;
        yield* fixture.fs.makeDirectory(folder, { recursive: true });
        yield* fixture.fs.writeFileString(`${folder}/payload`, "leftover data");
        yield* fixture.fs.utimes(folder, 1, 1);
        const report = yield* fixture.service.runNow;
        expect(report.entries).toEqual([
          expect.objectContaining({
            path: folder,
            outcome: "kept",
            bytes: 13,
            reason: "No thread uses this folder, and it isn't a git worktree",
          }),
        ]);
        expect(report.bytesFreed).toBe(0);
        expect(yield* fixture.fs.readFileString(`${folder}/payload`)).toBe("leftover data");
      }),
    ),
  );

  it.live("continues after an inaccessible directory's git probe", (context) =>
    runCleanupTest(
      Effect.gen(function* () {
        if ((yield* HostProcess.isWindows) || (yield* HostProcess.UserId) === 0)
          return context.skip();
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        const blocked = `${fixture.config.worktreesDir}/a-inaccessible`;
        const orphan = `${fixture.config.worktreesDir}/z-repository/orphan`;
        yield* fixture.fs.makeDirectory(blocked);
        yield* fixture.fs.makeDirectory(orphan, { recursive: true });
        yield* fixture.fs.writeFileString(`${orphan}/file`, "x");
        yield* fixture.fs.chmod(blocked, 0);
        yield* fixture.fs.utimes(orphan, 1, 1);
        const report = yield* fixture.service.runNow.pipe(
          Effect.ensuring(fixture.fs.chmod(blocked, 0o700).pipe(Effect.orDie)),
        );
        expect(report.entries).toEqual([
          expect.objectContaining({ path: orphan, outcome: "kept", bytes: 1 }),
        ]);
        expect(yield* fixture.fs.exists(orphan)).toBe(true);
      }),
    ),
  );

  it.live.each(["win32", "linux"] as const)(
    "compares thread paths with host casing rules and excludes existing projects (%s)",
    (platform) =>
      runCleanupTest(
        Effect.gen(function* () {
          const fixture = yield* cleanupFixture().pipe(
            Effect.provideService(HostProcess.Platform, platform),
          );
          fixture.setThreads([]);
          const parent = `${fixture.config.worktreesDir}/repository`;
          const referenced = `${parent}/Referenced`;
          const project = `${parent}/Project`;
          const nested = `${parent}/Nested`;
          for (const folder of [referenced, project, nested]) {
            yield* fixture.fs.makeDirectory(`${folder}/child`, { recursive: true });
            yield* fixture.fs.utimes(folder, 1, 1);
          }
          fixture.setStoredWorktreePaths([fixture.worktree, referenced.toUpperCase()]);
          fixture.setProjectRoots([fixture.repo, project, `${nested}/child`]);
          const report = yield* fixture.service.runNow;
          expect(report.entries.map((entry) => entry.path).sort()).toEqual(
            platform === "win32" ? [] : [referenced],
          );
        }),
      ),
  );

  it.live("caps orphan entries while preserving kept totals", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const fixture = yield* cleanupFixture();
        fixture.setThreads([]);
        for (let i = 0; i < 205; i++) {
          const orphan = `${fixture.config.worktreesDir}/repository/orphan-${i}`;
          yield* fixture.fs.makeDirectory(orphan, { recursive: true });
          yield* fixture.fs.writeFileString(`${orphan}/file`, "x");
          yield* fixture.fs.utimes(orphan, 1, 1);
        }
        const report = yield* fixture.service.runNow;
        expect(report.entries).toHaveLength(200);
        expect(report.entries.every((entry) => entry.bytes === 1)).toBe(true);
        expect(report.omittedCount).toBe(5);
        expect(report.counts).toEqual({ removed: 0, kept: 205, failed: 0 });
        expect(report.bytesFreed).toBe(0);
      }),
    ),
  );
});

describe("storage cleanup reports and local file policies", () => {
  it.live("limits a project-scoped run to that project's worktrees and skips host files", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, setPolicy } = yield* cleanupFixture();
        setPolicy("tracked-changes");
        const other = yield* service.runProject(ProjectId.make("project-2"));
        expect(other.entries).toEqual([]);
        expect(yield* fs.exists(worktree)).toBe(true);
        const project = ProjectId.make("project-1");
        const preview = yield* service.runProject(project, {preview: true, paths: []});
        expect(preview.entries[0]).toMatchObject({path: worktree, outcome: "kept"});
        expect(yield* fs.exists(worktree)).toBe(true);
        yield* service.runProject(project, {preview: false, paths: ["/another/project"]});
        expect(yield* fs.exists(worktree)).toBe(true);
        const report = yield* service.runProject(project, {preview: false, paths: [worktree]});
        expect(report.entries.map((entry) => [entry.kind, entry.outcome])).toEqual([
          ["worktree", "kept"],
        ]);
        expect(yield* fs.exists(worktree)).toBe(true);
      }),
    ),
  );
  it.live("preserves a project checkout nested under the target path", () =>
    runCleanupTest(Effect.gen(function* () {
      const f = yield* cleanupFixture();
      const target = yield* f.completedTarget;
      f.setProjectRoots([f.repo, `${f.worktree}/nested-project`]);
      const report = yield* f.service.runWorktree(target);
      expect(report.entries[0]).toMatchObject({ outcome: "kept", reason: "Contains a project checkout" });
    })),
  );
  it.live("reads the thread snapshot once per sweep, not per worktree", () =>
    runCleanupTest(Effect.gen(function* () {
      const { service, snapshotReads } = yield* cleanupFixture();
      expect((yield* service.runNow).entries[0]).toMatchObject({ outcome: "kept" });
      expect(snapshotReads()).toBe(1);
    })),
  );
  it("decodes reports from servers without size fields", () => {
    const report = decodeCleanupReport({
      trigger: "manual",
      startedAt: "2026-06-10T12:00:00.000Z",
      finishedAt: "2026-06-10T12:00:01.000Z",
      entries: [
        {
          kind: "worktree",
          outcome: "removed",
          reason: "Removed",
          path: null,
          threadId: null,
          threadTitle: null,
        },
      ],
      counts: { removed: 1, kept: 0, failed: 0 },
      omittedCount: 0,
    });
    expect(report.bytesFreed).toBe(0);
    expect(report.entries[0]).toMatchObject({ bytes: null, files: null });
  });
  it.live.each([
    ["tracked.txt", "Has uncommitted changes"],
    [".env", "Has ignored local files"],
  ])("restores %s written after the final checkout inspection", ([file, reason]) =>
    runCleanupTest(Effect.gen(function* () {
      const f = yield* cleanupFixture();
      const target = yield* f.completedTarget;
      f.editBeforeRemoval(file);
      const report = yield* f.service.runWorktree(target);
      expect(report.entries[0]).toMatchObject({ outcome: "kept", reason, bytes: null });
      expect(report.bytesFreed).toBe(0);
      expect(yield* f.fs.readFileString(`${f.worktree}/${file}`)).toBe("late edit\n");
    })),
  );
  it.live("streams the current report and subsequent runs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service } = yield* cleanupFixture();
        const reports = yield* service.reports.pipe(
          Stream.take(2),
          Stream.tap((report) => (report === null ? service.runNow : Effect.void)),
          Stream.runCollect,
        );
        expect(reports[0]).toBeNull();
        expect(reports[1]).toEqual(yield* service.latestReport);
        expect(reports[1]?.counts).toEqual({ removed: 0, kept: 1, failed: 0 });
      }),
    ),
  );
  it.live("caps entries while preserving retention totals", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, worktree, setThreads } = yield* cleanupFixture();
        const threads = [];
        for (let i = 0; i < 205; i++) {
          const worktreePath = `${worktree}-${i}`;
          yield* fs.makeDirectory(worktreePath);
          threads.push(
            shell({
              id: ThreadId.make(`thread-${i + 2}`),
              branch: "feature",
              worktreePath,
              status: "running",
            }),
          );
        }
        threads.push(shell({ branch: "feature", worktreePath: worktree }));
        setThreads(threads);
        const report = yield* service.runNow;
        expect(report.entries).toHaveLength(200);
        expect(report.omittedCount).toBe(6);
        expect(report.counts).toEqual({ removed: 0, kept: 206, failed: 0 });
        expect(report.bytesFreed).toBe(0);
      }),
    ),
  );
  it.live("serializes concurrent requests and returns each run's report", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service } = yield* cleanupFixture();
        const reports = yield* Effect.all([service.runNow, service.runNow], {
          concurrency: "unbounded",
        });
        yield* service.drain;
        expect(
          reports.flatMap((report) => report.entries).filter((entry) => entry.kind === "worktree"),
        ).toMatchObject([{ outcome: "kept" }, { outcome: "kept" }]);
        expect(yield* service.latestReport).toEqual(reports[1]);
      }),
    ),
  );
  it.live("aggregates expired artifacts and rotated logs while retaining current logs", () =>
    runCleanupTest(
      Effect.gen(function* () {
        const { service, fs, config, enableFiles, disable } = yield* cleanupFixture();
        disable();
        enableFiles();
        yield* fs.makeDirectory(config.browserArtifactsDir, { recursive: true });
        yield* fs.makeDirectory(config.logsDir, { recursive: true });
        for (const name of ["one.png", "two.webm"]) {
          const file = config.browserArtifactsDir + "/" + name;
          yield* fs.writeFileString(file, "capture");
          yield* fs.utimes(file, 1, 1);
        }
        for (const name of ["server.log.1", "server.log.2", "server.log"]) {
          const file = config.logsDir + "/" + name;
          yield* fs.writeFileString(file, "log");
          yield* fs.utimes(file, 1, 1);
        }
        const report = yield* service.runNow;
        expect(report.entries.filter((entry) => entry.kind !== "worktree")).toMatchObject([
          {
            kind: "browser-artifacts",
            outcome: "removed",
            reason: "Removed 2 browser artifacts",
            bytes: 14,
            files: 2,
          },
          {
            kind: "logs",
            outcome: "removed",
            reason: "Removed 2 rotated logs",
            bytes: 6,
            files: 2,
          },
        ]);
        expect(report.bytesFreed).toBe(20);
        expect(yield* fs.readDirectory(config.browserArtifactsDir)).toEqual([]);
        expect(yield* fs.exists(config.logsDir + "/server.log")).toBe(true);
        expect(yield* fs.exists(config.logsDir + "/server.log.1")).toBe(false);
        expect(yield* fs.exists(config.logsDir + "/server.log.2")).toBe(false);
      }),
    ),
  );
});

it.effect.each(["published", "unpublished", "wrong-source", "wrong-base", "extra-commit"] as const)(
  "intermediate release checkout (%s)",
  (scenario) => runCleanupTest(Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const f = yield* cleanupFixture();
    f.disable();
    yield* f.command(f.repo, ["remote", "add", "origin", f.repo]);
    yield* f.command(f.repo, ["fetch", "origin", "main"]);
    yield* f.command(f.repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    const original = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
    yield* f.fs.writeFileString(`${f.worktree}/tracked.txt`, "release work\n");
    yield* f.command(f.worktree, ["commit", "-am", "Intermediate release commit"]);
    const checkout = (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    const source = (yield* f.command(f.repo, ["commit-tree", `${checkout}^{tree}`, "-p", checkout, "-m", "Final release head"])).stdout.trim();
    yield* f.fs.writeFileString(`${f.repo}/tracked.txt`, "release work\n");
    yield* f.command(f.repo, ["commit", "-am", "Squashed release"]);
    const published = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
    f.setCommitDeliveries([{ headSha: scenario === "wrong-source" ? original : source,
      mergeCommitSha: scenario === "unpublished" ? source : published,
      baseRefName: scenario === "wrong-base" ? "other" : "main" }]);
    if (scenario === "extra-commit") {
      yield* f.fs.writeFileString(`${f.worktree}/unique.txt`, "keep this\n");
      yield* f.command(f.worktree, ["add", "."]);
      yield* f.command(f.worktree, ["commit", "-m", "Unique work after release"]);
    }
    const expectedHead = (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    const owner = shell({ branch: "feature", worktreePath: f.worktree, status: "completed" });
    f.setThreads([owner]);
    const report = yield* f.service.runWorktree({ projectId: owner.projectId, path: f.worktree, branch: "feature",
      expectedHead, deliveredCommit: published, threadIds: [owner.id] });
    expect(report.entries[0]?.outcome).toBe(scenario === "published" ? "removed" : "kept");
    expect(yield* f.fs.exists(f.worktree)).toBe(scenario !== "published");
    expect((yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(published);
  })),
);

it.effect.each(["discard-dirty", "discard-untracked", "discard-generated", "discard-ignored", "discard-open", "discard-unmerged", "discard-running", "discard-wrong-head", "archived-handoff", "metadata-with-user-file", "clean", "completed-unsettled", "idle-owner", "failed-owner", "interrupted-owner", "cancelled-owner", "rolled-back-owner", "failed-active", "failed-input", "idle-session", "shared-idle", "running", "input", "pinned", "held", "dirty", "untracked", "untracked-policy", "ignored", "ignored-default", "ignored-generated", "ignored-build-output", "changed-head", "unmerged", "unlisted-owner", "other-path", "late-edit", "late-ref", "unrelated", "separate-repo", "same-repo-alias", "undelivered", "squash", "squash-wrong-head", "squash-main-advanced", "carried"] as const)(
  "scoped managed closeout (%s)", scenario => runCleanupTest(Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const f = yield* cleanupFixture();
    if (scenario !== "unrelated") f.disable();
    if (scenario === "ignored") f.setPolicy("any-local-files");
    if (scenario === "untracked-policy") f.setPolicy("tracked-changes");
    yield* f.command(f.repo, ["remote", "add", "origin", f.repo]);
    yield* f.command(f.repo, ["fetch", "origin", "main"]);
    yield* f.command(f.repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    const root = shell({ branch: "feature", worktreePath: f.worktree, status: "completed", settledAt: at(-10 * DAY_MS) });
    const other = shell({ id: ThreadId.make("other"), branch: "feature", worktreePath: f.worktree,
      status: "completed", settledAt: at(-10 * DAY_MS) });
    const owners = scenario === "shared-idle" || scenario === "unlisted-owner" ? [root, other] : [root];
    const inactiveStatus = { "idle-owner": "idle", "failed-owner": "failed", "interrupted-owner": "interrupted",
      "cancelled-owner": "cancelled", "rolled-back-owner": "rolled_back" } as const;
    if (scenario in inactiveStatus) owners[0] = { ...root, status: inactiveStatus[scenario as keyof typeof inactiveStatus] };
    if (scenario === "failed-active") owners[0] = { ...root, status: "failed", activeRunId: RunId.make("new-run") };
    if (scenario === "failed-input") owners[0] = { ...root, status: "failed", pendingRuntimeRequest: { kind: "user_input" } as typeof root.pendingRuntimeRequest };
    if (scenario === "unrelated") {
      yield* f.command(f.repo, ["worktree", "add", "-b", "unrelated", `${f.worktree}-other`]);
      owners.push({ ...other, branch: "unrelated", worktreePath: `${f.worktree}-other` });
    }
    if (scenario === "separate-repo" || scenario === "same-repo-alias") {
      const directory = f.repo + "-second";
      if (scenario === "separate-repo") {
        yield* f.command(f.repo, ["init", "-b", "feature", directory]);
        yield* f.fs.writeFileString(directory + "/draft", "other project");
        yield* f.fs.writeFileString(f.repo + "/.git/info/exclude", "node_modules/\n");
        yield* f.fs.makeDirectory(f.worktree + "/node_modules");
        yield* f.fs.writeFileString(f.worktree + "/node_modules/cache", "x".repeat(1024 * 1024));
      } else {
        yield* f.command(f.repo, ["worktree", "add", "--detach", directory]);
      }
      f.setProjectRoots([f.repo, directory]);
      owners.push({ ...other, projectId: ProjectId.make("project-2"), worktreePath: null });
    }
    if (scenario === "completed-unsettled") owners[0] = { ...root, settledAt: null };
    if (scenario === "running" || scenario === "discard-running") owners[0] = { ...root, status: "running", activeRunId: RunId.make("new-run") };
    if (scenario === "pinned") owners[0] = { ...root, pinnedAt: at(-DAY_MS) };
    if (scenario === "held") owners[0] = { ...root, settledOverride: "active" };
    if (scenario === "input") owners[0] = { ...root, pendingRuntimeRequest: { kind: "user_input" } as typeof root.pendingRuntimeRequest };
    f.setThreads(owners);
    if (scenario === "idle-session") f.setOpenSessionCwd(f.worktree);
    let head = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
    if (scenario === "dirty" || scenario === "discard-dirty") yield* f.fs.writeFileString(`${f.worktree}/tracked.txt`, "keep this edit\n");
    if (scenario === "untracked" || scenario === "untracked-policy") yield* f.fs.writeFileString(`${f.worktree}/notes.txt`, "unique local work");
    if (scenario === "ignored-generated") {
      yield* f.fs.writeFileString(`${f.repo}/.git/info/exclude`, ".next/\n.tmp/\nnode_modules/\n");
      for (const directory of [".next", ".tmp", "node_modules"]) {
        yield* f.fs.makeDirectory(`${f.worktree}/${directory}`, { recursive: true });
        yield* f.fs.writeFileString(`${f.worktree}/${directory}/cache`, "generated");
      }
    }
    if (scenario === "ignored-build-output") {
      yield* f.fs.writeFileString(`${f.repo}/.git/info/exclude`, "node_modules/\ndist/\n.vite-hooks/\n");
      for (const directory of ["node_modules/pkg", "packages/app/dist", ".vite-hooks/_"]) {
        yield* f.fs.makeDirectory(`${f.worktree}/${directory}`, { recursive: true });
        yield* f.fs.writeFileString(`${f.worktree}/${directory}/generated`, "generated");
      }
    }
    if (scenario === "discard-untracked") yield* f.fs.writeFileString(`${f.worktree}/local-notes.txt`, "authorized discard");
    if (scenario === "discard-generated") {
      yield* f.fs.writeFileString(`${f.repo}/.git/info/exclude`, ".tot/\n");
      yield* f.fs.makeDirectory(`${f.worktree}/.tot/composer-drop-vite/deps`, { recursive: true });
      yield* f.fs.writeFileString(`${f.worktree}/.tot/composer-drop-vite/deps/_metadata.json`, "{}");
      yield* f.fs.makeDirectory(`${f.worktree}/.tot/handoffs/composer-drop`, { recursive: true });
      yield* f.fs.writeFileString(`${f.worktree}/.tot/handoffs/composer-drop/pr-body.md`, "authorized legacy evidence");
    }
    if (scenario === "ignored" || scenario === "ignored-default" || scenario === "discard-ignored") yield* f.fs.writeFileString(`${f.worktree}/.env`, "keep audit material\n");
    if (scenario === "archived-handoff" || scenario === "metadata-with-user-file") {
      yield* f.command(f.repo, ["config", "core.excludesFile", `${f.repo}/.git/info/exclude`]);
      yield* f.fs.writeFileString(`${f.repo}/.git/info/exclude`, ".tot/\n");
      yield* f.fs.makeDirectory(`${f.worktree}/.tot/handoffs`, { recursive: true });
      yield* f.fs.writeFileString(`${f.worktree}/.tot/handoffs/result.json`, JSON.stringify({ kind: "handoff-ready", summary: "Unique evidence" }));
      if (scenario === "metadata-with-user-file") yield* f.fs.writeFileString(`${f.worktree}/.tot/unique.txt`, "keep unique work");
    }
    if (scenario.startsWith("discard-") && !["discard-unmerged", "discard-open"].includes(scenario))
      f.setCommitDeliveries([{ headSha: scenario === "discard-wrong-head" ? "b".repeat(40) : head,
        mergeCommitSha: head, baseRefName: "main" }]);
    const newWork = ["unmerged", "undelivered", "squash", "squash-wrong-head", "squash-main-advanced", "carried"].includes(scenario);
    if (newWork) {
      yield* f.fs.writeFileString(`${f.worktree}/tracked.txt`, "unmerged\n");
      yield* f.command(f.worktree, ["commit", "-am", "unmerged work"]);
    }
    const expectedHead = newWork ? (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim() : head;
    if (scenario === "squash" || scenario === "squash-wrong-head" || scenario === "squash-main-advanced") {
      yield* f.fs.writeFileString(`${f.repo}/tracked.txt`, "unmerged\n");
      yield* f.command(f.repo, ["commit", "-am", "squashed delivery"]);
      head = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
      f.setCommitDeliveries([{ headSha: scenario === "squash-wrong-head" ? "b".repeat(40) : expectedHead,
        mergeCommitSha: head, baseRefName: "main" }]);
    }
    if (scenario === "squash-main-advanced") yield* f.command(f.repo, ["commit", "--allow-empty", "-m", "later main work"]);
    // Another pushed branch (one PR carrying several worker branches) already holds this work.
    if (scenario === "carried") yield* f.command(f.repo, ["branch", "carrier", expectedHead]);
    if (scenario === "late-edit") f.editBeforeRemoval();
    if (scenario === "late-ref") f.moveRefBeforeDeletion();
    const primaryHead = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
    const report = yield* f.service.runWorktree({ projectId: root.projectId,
      path: scenario === "other-path" ? `${f.worktree}-unrelated` : f.worktree,
      branch: "feature", expectedHead: scenario === "changed-head" ? "b".repeat(40) : expectedHead,
      deliveredCommit: scenario === "undelivered" ? expectedHead : head, threadIds: scenario === "shared-idle" ? owners.map(owner => owner.id) as [ThreadId, ...ThreadId[]] : [root.id],
      ...(scenario.startsWith("discard-") ? { discardLocalChanges: true } : {}) });
    const removed = ["discard-dirty", "discard-untracked", "discard-generated", "discard-ignored", "clean", "completed-unsettled", "idle-session", "unrelated", "separate-repo", "squash", "squash-main-advanced", "ignored-build-output"].includes(scenario);
    expect(yield* f.fs.exists(f.worktree)).toBe(!removed && scenario !== "late-ref");
    expect(report.entries).toHaveLength(1);
    expect(report.entries[0]?.outcome, report.entries[0]?.reason).toBe(removed ? "removed" : scenario === "late-ref" ? "failed" : "kept");
    expect((yield* f.command(f.repo, ["branch", "--list", "feature"])).stdout.trim()).toBe(removed ? "" : scenario === "late-ref" ? "feature" : "+ feature");
    if (scenario === "separate-repo") {
      expect(yield* f.fs.readFileString(f.repo + "-second/draft")).toBe("other project");
      expect(report.bytesFreed).toBeGreaterThanOrEqual(1024 * 1024);
    }
    if (scenario === "unrelated") expect(yield* f.fs.exists(`${f.worktree}-other`)).toBe(true);
    expect((yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(primaryHead);
    if (scenario === "archived-handoff")
      expect(yield* f.fs.exists(`${f.worktree}/.tot/handoffs/result.json`)).toBe(true);
    expect(yield* f.fs.exists(f.repo)).toBe(true);
  })),
);

it.effect.each([
  "branch-failure",
  "main-dirty",
  "main-ignored",
  "main-ignored-collision",
  "main-active",
  "main-ahead",
  "main-other-branch",
  "fast-forward",
  "different-repository",
  "protected-default",
] as const)("managed closeout recovery preserves the registered checkout (%s)", (scenario) =>
  runCleanupTest(
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const f = yield* cleanupFixture();
      f.disable();
      const remote = yield* f.fs.makeTempDirectoryScoped({ prefix: "cleanup-remote-" });
      yield* f.command(f.repo, ["clone", "--bare", f.repo, remote]);
      yield* f.command(f.repo, ["remote", "add", "origin", remote]);
      yield* f.command(f.repo, ["fetch", "origin", "main"]);
      yield* f.command(f.repo, [
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/main",
      ]);
      const head = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
      const owner = shell({
        branch: "feature",
        worktreePath: f.worktree,
        status: "completed",
        settledAt: at(-10 * DAY_MS),
      });
      const owners = [owner];
      if (scenario === "main-active")
        owners.push(
          shell({
            id: ThreadId.make("root-worker"),
            branch: "main",
            worktreePath: null,
            status: "running",
            activeRunId: RunId.make("active"),
          }),
        );
      f.setThreads(owners);
      if (scenario === "branch-failure") f.failBranchOnce();
      if (scenario === "main-dirty")
        yield* f.fs.writeFileString(`${f.repo}/tracked.txt`, "local edit");
      if (scenario === "main-ahead")
        yield* f.command(f.repo, ["commit", "--allow-empty", "-m", "unmerged local"]);
      if (scenario === "main-other-branch")
        yield* f.command(f.repo, ["checkout", "-b", "chore/own-work"]);
      if (scenario === "main-ignored" || scenario === "main-ignored-collision")
        yield* f.fs.writeFileString(`${f.repo}/.env`, "keep private configuration");
      let published = head;
      if (scenario === "main-ignored-collision") {
        yield* f.fs.writeFileString(`${f.worktree}/.env`, "tracked upstream file");
        yield* f.command(f.worktree, ["add", "-f", ".env"]);
        yield* f.command(f.worktree, ["commit", "-m", "track previously ignored path"]);
        published = (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim();
        yield* f.command(f.repo, ["push", "origin", `${published}:refs/heads/main`]);
      }
      if (scenario === "fast-forward" || scenario === "main-ignored") {
        published = (yield* f.command(f.repo, [
          "commit-tree",
          "HEAD^{tree}",
          "-p",
          "HEAD",
          "-m",
          "remote advancement",
        ])).stdout.trim();
        yield* f.command(f.repo, ["push", "origin", `${published}:refs/heads/main`]);
      }
      const target = {
        projectId: owner.projectId,
        path: f.worktree,
        branch: "feature",
        expectedHead: scenario === "main-ignored-collision" ? published : head,
        deliveredCommit: scenario === "main-ignored-collision" ? published : head,
        threadIds: [owner.id] as [ThreadId, ...ThreadId[]],
      };
      if (scenario === "different-repository") {
        yield* f.fs.remove(`${f.worktree}/.git`);
        yield* f.command(f.worktree, ["init", "-b", "feature"]);
      }
      if (scenario === "protected-default") {
      yield* f.command(f.repo, ["branch", "-m", "main", "scratch"]);
      yield* f.command(f.worktree, ["branch", "-m", "main"]);
      f.setThreads([{ ...owner, branch: "main" }]);
      target.branch = "main";
    }
    const mainHeadBefore = (yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
    const first = yield* f.service.runWorktree(target);
      // A main checkout the user is using (local edits, unmerged commits, active work) is left
      // exactly as it is; the delivered worktree's closeout still completes.
      const mainInUse =
        scenario === "main-dirty" ||
        scenario === "main-active" ||
        scenario === "main-ahead" ||
        scenario === "main-other-branch";
      expect(first.entries[0]?.outcome).toBe(
        scenario === "fast-forward" || scenario === "main-ignored" || scenario === "main-ignored-collision" || mainInUse ? "removed" : scenario === "branch-failure" ? "failed" : "kept",
      );
      if (mainInUse) {
        expect(first.entries[0]?.reason).toMatch(/project checkout left as is/i);
        expect(yield* f.fs.exists(f.worktree)).toBe(false);
        expect((yield* f.command(f.repo, ["branch", "--list", "feature"])).stdout.trim()).toBe("");
        expect((yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(mainHeadBefore);
        if (scenario === "main-dirty")
          expect(yield* f.fs.readFileString(`${f.repo}/tracked.txt`)).toBe("local edit");
        if (scenario === "main-other-branch")
          expect((yield* f.command(f.repo, ["branch", "--show-current"])).stdout.trim()).toBe(
            "chore/own-work",
          );
        return;
      }
      if (scenario === "main-ignored" || scenario === "main-ignored-collision")
        expect(yield* f.fs.readFileString(`${f.repo}/.env`)).toBe("keep private configuration");
      if (scenario === "main-ignored-collision") {
        expect((yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(head);
        return;
      }
      if (scenario === "different-repository" || scenario === "protected-default") {
        expect(yield* f.fs.exists(f.worktree)).toBe(true);
        return;
      }
      expect(yield* f.fs.exists(f.worktree)).toBe(false);
      const second = yield* f.service.runWorktree(target);
      expect(second.entries[0]?.outcome).toBe("removed");
      expect((yield* f.command(f.repo, ["branch", "--list", "feature"])).stdout.trim()).toBe("");
      expect((yield* f.command(f.repo, ["rev-parse", "HEAD"])).stdout.trim()).toBe(mainHeadBefore);
    }),
  ),
);

it.effect.each(["owned", "unknown", "pending", "dirty", "ignored", "unmerged", "dependent", "staged", "operation", "hidden-index", "rebase-head", "rebasing"] as const)(
  "deleted worker exact closeout (%s)", (scenario) => runCleanupTest(Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const f = yield* cleanupFixture();
    const target = { ...(yield* f.completedTarget), deletedOwner: true };
    if (scenario === "unknown") yield* f.clearOwnership;
    if (scenario === "dirty" || scenario === "staged") {
      yield* f.fs.writeFileString(`${f.worktree}/tracked.txt`, "keep this work");
      if (scenario === "staged") yield* f.command(f.worktree, ["add", "."]);
    }
    if (scenario === "hidden-index") {
      yield* f.command(f.worktree, ["update-index", "--assume-unchanged", "tracked.txt"]);
      yield* f.fs.writeFileString(`${f.worktree}/tracked.txt`, "hidden local work");
      expect((yield* f.command(f.worktree, ["status", "--porcelain"])).stdout).toBe("");
    }
    if (scenario === "ignored") yield* f.fs.writeFileString(`${f.worktree}/.env`, "private");
    if (scenario === "unmerged") {
      yield* f.command(f.worktree, ["commit", "--allow-empty", "-m", "unique work"]);
      target.expectedHead = (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    }
    if (scenario === "dependent")
      yield* f.command(f.repo, ["config", "branch.stack.gh-merge-base", "feature"]);
    if (scenario === "operation") {
      const admin = (yield* f.command(f.worktree, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      yield* f.fs.writeFileString(`${admin}/MERGE_HEAD`, target.expectedHead);
    }
    if (scenario === "rebase-head" || scenario === "rebasing") {
      const admin = (yield* f.command(f.worktree, ["rev-parse", "--absolute-git-dir"])).stdout.trim();
      yield* f.fs.writeFileString(`${admin}/REBASE_HEAD`, target.expectedHead);
      if (scenario === "rebasing") yield* f.fs.makeDirectory(`${admin}/rebase-merge`);
    }
    f.deleteOwner(scenario === "pending");
    const result = yield* f.service.runWorktree(target);
    const removed = scenario === "owned" || scenario === "rebase-head";
    expect(result.entries[0]?.outcome, result.entries[0]?.reason).toBe(removed ? "removed" : "kept");
    expect(yield* f.fs.exists(f.worktree)).toBe(!removed);
    if (scenario === "pending") {
      f.deleteOwner(false);
      expect((yield* f.service.runWorktree(target)).entries[0]?.outcome).toBe("removed");
    }
  })),
);

it.effect.each(["delivered", "deleted-assigned", "unmerged-current", "unmerged-assigned", "late-switch"] as const)(
  "handles a managed checkout whose worker switched branches (%s)", (scenario) => runCleanupTest(Effect.gen(function* () {
    yield* TestClock.setTime(NOW_MS);
    const f = yield* cleanupFixture();
    const target = yield* f.completedTarget;
    if (scenario === "unmerged-assigned")
      yield* f.command(f.worktree, ["commit", "--allow-empty", "-m", "undelivered assigned branch"]);
    yield* f.command(f.worktree, ["switch", "-c", "follow-up", "main"]);
    if (scenario === "unmerged-current") {
      yield* f.command(f.worktree, ["commit", "--allow-empty", "-m", "undelivered current branch"]);
      target.expectedHead = (yield* f.command(f.worktree, ["rev-parse", "HEAD"])).stdout.trim();
    }
    if (scenario === "late-switch") f.switchBeforeRemoval("feature");
    // The worker deleted its assigned branch after switching; nothing is left on it to deliver.
    if (scenario === "deleted-assigned") yield* f.command(f.repo, ["branch", "-D", "feature"]);
    const removed = scenario === "delivered" || scenario === "deleted-assigned";
    const result = yield* f.service.runWorktree(target);
    expect(result.entries[0]?.outcome, result.entries[0]?.reason).toBe(removed ? "removed" : "kept");
    expect(yield* f.fs.exists(f.worktree)).toBe(!removed);
    expect((yield* f.command(f.repo, ["branch", "--show-current"])).stdout.trim()).toBe("main");
    const branches = (yield* f.command(f.repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads"])).stdout.split("\n");
    expect(branches).toEqual(expect.arrayContaining(scenario === "deleted-assigned" ? ["follow-up", "main"] : ["feature", "follow-up", "main"]));
    if (scenario === "delivered") {
      expect(f.thread(target.threadIds[0])).toMatchObject({ worktreePath: null, branch: null });
      const retry = yield* f.service.runWorktree(target);
      expect(retry.entries[0]?.outcome).toBe("removed");
    }
  })),
);

it.live("rechecks when an archived worker attaches during measurement", () =>
  runCleanupTest(Effect.gen(function* () {
    const f = yield* pausedMeasurementFixture();
    const target = yield* f.completedTarget;
    const cleanup = yield* Effect.forkChild(f.service.runWorktree(target));
    yield* Deferred.await(f.measuring);
    f.setThreads([
      shell({ branch: "feature", worktreePath: f.worktree, status: "completed" }),
      shell({ id: ThreadId.make("archived"), branch: "feature", worktreePath: f.worktree, archivedAt: at(0) }),
    ]);
    yield* Deferred.succeed(f.resume, undefined);
    const report = yield* Fiber.join(cleanup);
    expect(report.entries[0]).toMatchObject({
      outcome: "kept", reason: "Thread activity or shared worktree changed since check",
    });
    expect(yield* f.fs.exists(f.worktree)).toBe(true);
  })),
);
