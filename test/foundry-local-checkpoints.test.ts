import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  checkpointLocalWork,
  listLocalCheckpointSnapshotIds,
  localCheckpointHistory,
  localCheckpointStatus,
} from "../foundry/local-checkpoints.ts";
import { exportPatch, materialize, readTextVersion, snapshotRecord } from "../foundry/snapshots.ts";
import { Store } from "../src/store.ts";

function git(cwd: string, args: string[]) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"))),
      GIT_AUTHOR_NAME: "Tot Test",
      GIT_AUTHOR_EMAIL: "tot-test@example.com",
      GIT_COMMITTER_NAME: "Tot Test",
      GIT_COMMITTER_EMAIL: "tot-test@example.com",
      LC_ALL: "C",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeText(root: string, relPath: string, content: string) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function createRemoteAndClone(root: string, name = "repo") {
  const remote = join(root, `${name}-remote.git`);
  const seed = join(root, `${name}-seed`);
  const local = join(root, `${name}-local`);
  git(root, ["init", "--bare", "-b", "main", remote]);
  git(root, ["init", "-b", "main", seed]);
  writeText(seed, "src/app.ts", "export const version = 1;\n");
  git(seed, ["add", "."]);
  git(seed, ["commit", "-m", "c1"]);
  git(seed, ["remote", "add", "origin", remote]);
  git(seed, ["push", "-u", "origin", "main"]);
  git(root, ["clone", remote, local]);
  const c1 = git(seed, ["rev-parse", "HEAD"]);
  return { remote, seed, local, c1 };
}

function pushCommit(seed: string, relPath: string, content: string, message: string) {
  writeText(seed, relPath, content);
  git(seed, ["add", "."]);
  git(seed, ["commit", "-m", message]);
  git(seed, ["push", "origin", "main"]);
  return git(seed, ["rev-parse", "HEAD"]);
}

function snapshotFileText(store: Store, snapshotId: string, relPath: string) {
  const entry = snapshotRecord(store, snapshotId).files.find((f) => f.path === relPath);
  return entry ? readTextVersion(store, entry.blob, 1024 * 1024) : null;
}

test("clean main fast-forwards from verified disposable remote, continued dirty work is preserved, and later clean sessions re-check freshness", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-remote-"));
  const dataDir = join(temp, "data");
  let store = new Store(dataDir);
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  const { seed, local, c1 } = createRemoteAndClone(temp);
  const c2 = pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");
  const target = {
    environmentId: "env-1",
    projectId: "proj-1",
    root: local,
    threadId: "worker-1",
    runId: "run-1",
  };

  // 1. Initial start: clean local main behind origin/main -> safely fast-forwards.
  const s1 = await checkpointLocalWork(store, target, "start");
  assert.equal(s1.repoKind, "git");
  assert.equal(s1.syncStatus, "fast-forwarded");
  assert.equal(s1.synced, true);
  assert.equal(s1.newBaseline, true);
  assert.equal(s1.reusedSnapshot, false);
  assert.equal(s1.baselineSnapshotId, s1.snapshotId);
  assert.equal(s1.parentSnapshotId, null);
  assert.equal(s1.warnings.length, 0);
  assert.equal(s1.git?.previousHeadCommit, c1);
  assert.equal(s1.git?.headCommit, c2);
  assert.equal(s1.git?.localMainCommit, c2);
  assert.equal(s1.git?.remoteMainCommit, c2);
  assert.equal(s1.git?.trackingMainCommit, c2);
  assert.equal(git(local, ["rev-parse", "HEAD"]), c2);
  assert.equal(git(local, ["rev-parse", "refs/heads/main"]), c2);
  assert.equal(git(local, ["rev-parse", "refs/remotes/origin/main"]), c2);
  assert.equal(readFileSync(join(local, "src/app.ts"), "utf8"), "export const version = 2;\n");
  assert.equal(snapshotFileText(store, s1.snapshotId, "src/app.ts"), "export const version = 2;\n");

  // 2. Worker edits locally while remote advances to c3.
  writeText(local, "src/app.ts", "export const version = 2.5;\n");
  const c3 = pushCommit(seed, "src/app.ts", "export const version = 3;\n", "c3");

  // Checkpoint must NOT fetch/rebase/sync or lose baseline.
  const s2 = await checkpointLocalWork(store, { ...target, runId: "run-2" }, "checkpoint");
  assert.equal(s2.syncStatus, "not-applicable");
  assert.equal(s2.synced, false);
  assert.equal(s2.newBaseline, false);
  assert.equal(s2.reusedSnapshot, false);
  assert.equal(s2.parentSnapshotId, s1.snapshotId);
  assert.equal(s2.baselineSnapshotId, s1.snapshotId);
  assert.equal(git(local, ["rev-parse", "HEAD"]), c2);
  assert.equal(readFileSync(join(local, "src/app.ts"), "utf8"), "export const version = 2.5;\n");
  assert.equal(
    snapshotFileText(store, s2.snapshotId, "src/app.ts"),
    "export const version = 2.5;\n",
  );

  // 3. Continued work (`start` while dirty) must preserve active edits, keep baseline, warn, and reuse unchanged snapshot.
  const s3 = await checkpointLocalWork(
    store,
    { ...target, threadId: "worker-2", runId: "run-3" },
    "start",
  );
  assert.equal(s3.syncStatus, "dirty");
  assert.equal(s3.synced, false);
  assert.equal(s3.newBaseline, false);
  assert.equal(s3.reusedSnapshot, true);
  assert.equal(s3.snapshotId, s2.snapshotId);
  assert.equal(s3.baselineSnapshotId, s1.snapshotId);
  assert.equal(s3.git?.headCommit, c2);
  assert.equal(s3.git?.remoteMainCommit, c3);
  assert.equal(s3.git?.dirty, true);
  assert.equal(git(local, ["rev-parse", "HEAD"]), c2);
  assert.equal(readFileSync(join(local, "src/app.ts"), "utf8"), "export const version = 2.5;\n");
  assert.ok(s3.warnings.some((w) => /uncommitted changes/i.test(w)));

  // 4. Later clean session after edits are cleared checks remote freshness and fast-forwards to c3.
  git(local, ["checkout", "--", "src/app.ts"]);
  const s4 = await checkpointLocalWork(
    store,
    { ...target, threadId: "worker-3", runId: "run-4" },
    "start",
  );
  assert.equal(s4.syncStatus, "fast-forwarded");
  assert.equal(s4.synced, true);
  assert.equal(s4.newBaseline, true);
  assert.equal(s4.reusedSnapshot, false);
  assert.equal(s4.parentSnapshotId, s2.snapshotId);
  assert.equal(s4.baselineSnapshotId, s4.snapshotId);
  assert.equal(s4.git?.previousHeadCommit, c2);
  assert.equal(s4.git?.headCommit, c3);
  assert.equal(git(local, ["rev-parse", "HEAD"]), c3);
  assert.equal(readFileSync(join(local, "src/app.ts"), "utf8"), "export const version = 3;\n");
  assert.equal(snapshotFileText(store, s4.snapshotId, "src/app.ts"), "export const version = 3;\n");

  // 5. Repeat clean start at latest c3 reports up-to-date and reuses snapshot without creating a new row.
  const countBefore = Number(
    store
      .statement(
        "SELECT COUNT(*) AS count FROM project_versions WHERE key GLOB 'project-version:snapshot:*'",
      )
      .get()?.count,
  );
  const s5 = await checkpointLocalWork(
    store,
    { ...target, threadId: "worker-3", runId: "run-5" },
    "start",
  );
  const countAfter = Number(
    store
      .statement(
        "SELECT COUNT(*) AS count FROM project_versions WHERE key GLOB 'project-version:snapshot:*'",
      )
      .get()?.count,
  );
  assert.equal(s5.syncStatus, "up-to-date");
  assert.equal(s5.synced, false);
  assert.equal(s5.reusedSnapshot, true);
  assert.equal(s5.snapshotId, s4.snapshotId);
  assert.equal(countAfter, countBefore);

  // 6. Durable across Store reopen.
  store.close();
  store = new Store(dataDir);
  const status = localCheckpointStatus(store, "env-1", "proj-1");
  assert.ok(status);
  assert.equal(status.headSnapshotId, s4.snapshotId);
  assert.equal(status.baselineSnapshotId, s4.snapshotId);
  assert.equal(status.earliestSnapshotId, s1.snapshotId);
  assert.equal(localCheckpointHistory(store, "env-1", "proj-1").length, 5);
  assert.deepEqual(listLocalCheckpointSnapshotIds(store, "env-1", "proj-1"), [
    s4.snapshotId,
    s2.snapshotId,
    s1.snapshotId,
  ]);
});

test("ahead, diverged, remote rewrite, other checked-out branch, detached HEAD, active Git op, and unreachable remote never falsely sync", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-states-"));
  const store = new Store(join(temp, "data"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  // Ahead local main
  {
    const { local, c1 } = createRemoteAndClone(temp, "ahead");
    writeText(local, "src/local.ts", "export const localOnly = true;\n");
    git(local, ["add", "."]);
    git(local, ["commit", "-m", "local-ahead"]);
    const localHead = git(local, ["rev-parse", "HEAD"]);
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "ahead", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "ahead");
    assert.equal(res.synced, false);
    assert.equal(res.git?.headCommit, localHead);
    assert.equal(res.git?.remoteMainCommit, c1);
    assert.equal(git(local, ["rev-parse", "HEAD"]), localHead);
    assert.ok(res.warnings.some((w) => /ahead of 'origin\/main'/i.test(w)));
  }

  // Diverged local main (local commit + remote commit)
  {
    const { seed, local, c1 } = createRemoteAndClone(temp, "diverged");
    const remoteCommit = pushCommit(
      seed,
      "src/remote.ts",
      "export const r = 1;\n",
      "remote-diverge",
    );
    writeText(local, "src/local.ts", "export const l = 1;\n");
    git(local, ["add", "."]);
    git(local, ["commit", "-m", "local-diverge"]);
    const localHead = git(local, ["rev-parse", "HEAD"]);
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "diverged", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "diverged");
    assert.equal(res.synced, false);
    assert.equal(res.git?.headCommit, localHead);
    assert.equal(res.git?.remoteMainCommit, remoteCommit);
    assert.equal(git(local, ["rev-parse", "HEAD"]), localHead);
    // Remote tracking ref must remain untouched when sync does not proceed.
    assert.equal(git(local, ["rev-parse", "refs/remotes/origin/main"]), c1);
    assert.ok(res.warnings.some((w) => /diverged/i.test(w)));
  }

  // Remote force-push rewrite (tracking ref diverged from remote main)
  {
    const { seed, local } = createRemoteAndClone(temp, "rewrite");
    pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");
    git(local, ["fetch", "origin", "refs/heads/main:refs/remotes/origin/main"]);
    git(seed, ["reset", "--hard", "HEAD~1"]);
    writeText(seed, "src/app.ts", "export const version = 200;\n");
    git(seed, ["commit", "-am", "c2-rewritten"]);
    git(seed, ["push", "--force", "origin", "main"]);
    const localBefore = git(local, ["rev-parse", "HEAD"]);
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "rewrite", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "diverged");
    assert.equal(res.synced, false);
    assert.equal(git(local, ["rev-parse", "HEAD"]), localBefore);
    assert.ok(res.warnings.some((w) => /without forcing/i.test(w)));
  }

  // Other checked-out branch
  {
    const { seed, local, c1 } = createRemoteAndClone(temp, "feature");
    pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");
    git(local, ["checkout", "-b", "feature/work"]);
    writeText(local, "src/feature.ts", "export const feat = true;\n");
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "feature", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "other-branch");
    assert.equal(res.synced, false);
    assert.equal(res.git?.branch, "feature/work");
    assert.equal(res.git?.dirty, true);
    assert.equal(git(local, ["symbolic-ref", "--short", "HEAD"]), "feature/work");
    assert.equal(git(local, ["rev-parse", "refs/heads/main"]), c1);
    assert.equal(
      snapshotFileText(store, res.snapshotId, "src/feature.ts"),
      "export const feat = true;\n",
    );
    assert.ok(res.warnings.some((w) => /feature\/work/i.test(w)));
  }

  // Detached HEAD
  {
    const { seed, local, c1 } = createRemoteAndClone(temp, "detached");
    pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");
    git(local, ["checkout", "--detach", c1]);
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "detached", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "detached-head");
    assert.equal(res.synced, false);
    assert.equal(res.git?.detached, true);
    assert.equal(git(local, ["rev-parse", "HEAD"]), c1);
    assert.ok(res.warnings.some((w) => /detached HEAD/i.test(w)));
  }

  // Active Git operation marker (MERGE_HEAD)
  {
    const { local, c1 } = createRemoteAndClone(temp, "merge-op");
    writeFileSync(join(local, ".git", "MERGE_HEAD"), c1 + "\n", "utf8");
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "merge-op", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "git-operation-in-progress");
    assert.equal(res.synced, false);
    assert.equal(res.git?.gitOperation, "merge");
    assert.ok(res.warnings.some((w) => /Active Git operation \(merge\)/i.test(w)));
  }

  // Unreachable remote
  {
    const { local } = createRemoteAndClone(temp, "offline");
    git(local, ["remote", "set-url", "origin", join(temp, "does-not-exist.git")]);
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "offline", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "remote-unavailable");
    assert.equal(res.synced, false);
    assert.ok(res.warnings.some((w) => /Could not verify remote/i.test(w)));
    assert.equal(
      snapshotFileText(store, res.snapshotId, "src/app.ts"),
      "export const version = 1;\n",
    );
  }

  // Remote exists but has no `refs/heads/main`
  {
    const emptyRemote = join(temp, "empty-remote.git");
    const local = join(temp, "no-remote-main-local");
    git(temp, ["init", "--bare", "-b", "main", emptyRemote]);
    mkdirSync(local);
    git(local, ["init", "-b", "main"]);
    writeText(local, "src/app.ts", "export const v = 1;\n");
    git(local, ["add", "."]);
    git(local, ["commit", "-m", "c1"]);
    git(local, ["remote", "add", "origin", emptyRemote]);
    const res = await checkpointLocalWork(
      store,
      {
        environmentId: "env",
        projectId: "no-remote-main",
        root: local,
        threadId: "t1",
        runId: "r1",
      },
      "start",
    );
    assert.equal(res.syncStatus, "no-remote-main");
    assert.equal(res.synced, false);
    assert.ok(res.warnings.some((w) => /does not have a 'main' branch/i.test(w)));
  }

  // Clean main blocked from fast-forwarding by an untracked ignored file collision
  {
    const { seed, local, c1 } = createRemoteAndClone(temp, "collision");
    writeText(local, ".gitignore", "local-ignored.txt\n");
    git(local, ["add", ".gitignore"]);
    git(local, ["commit", "-m", "ignore"]);
    git(local, ["push", "origin", "main"]);
    const baseHead = git(local, ["rev-parse", "HEAD"]);
    assert.notEqual(baseHead, c1);
    git(seed, ["pull", "--ff-only", "origin", "main"]);
    writeText(seed, "local-ignored.txt", "from remote\n");
    git(seed, ["add", "-f", "local-ignored.txt"]);
    git(seed, ["commit", "-m", "add colliding file"]);
    git(seed, ["push", "origin", "main"]);
    // Create the local ignored file so working tree appears clean to `git status`, but merge must refuse to overwrite it.
    writeText(local, "local-ignored.txt", "precious local ignored content\n");
    const res = await checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "collision", root: local, threadId: "t1", runId: "r1" },
      "start",
    );
    assert.equal(res.syncStatus, "sync-blocked");
    assert.equal(res.synced, false);
    assert.equal(git(local, ["rev-parse", "HEAD"]), baseHead);
    assert.equal(
      readFileSync(join(local, "local-ignored.txt"), "utf8"),
      "precious local ignored content\n",
    );
    assert.ok(res.warnings.some((w) => /untracked or ignored file would be overwritten/i.test(w)));
  }
});

test("supports unborn repos (clean sync, dirty preserve, remote-less) and remote-less committed repos", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-unborn-"));
  const store = new Store(join(temp, "data"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  const { remote, c1 } = createRemoteAndClone(temp, "seed");

  // Clean unborn `main` with valid origin/main -> safely fast-forwards to origin/main.
  const unbornClean = join(temp, "unborn-clean");
  mkdirSync(unbornClean);
  git(unbornClean, ["init", "-b", "main"]);
  git(unbornClean, ["remote", "add", "origin", remote]);
  const rClean = await checkpointLocalWork(
    store,
    {
      environmentId: "env",
      projectId: "unborn-clean",
      root: unbornClean,
      threadId: "t1",
      runId: "r1",
    },
    "start",
  );
  assert.equal(rClean.syncStatus, "fast-forwarded");
  assert.equal(rClean.synced, true);
  assert.equal(rClean.git?.unborn, false);
  assert.equal(rClean.git?.previousHeadCommit, null);
  assert.equal(rClean.git?.headCommit, c1);
  assert.equal(git(unbornClean, ["rev-parse", "HEAD"]), c1);
  assert.equal(
    snapshotFileText(store, rClean.snapshotId, "src/app.ts"),
    "export const version = 1;\n",
  );

  // Dirty unborn `main` with origin/main -> preserves untracked work without syncing.
  const unbornDirty = join(temp, "unborn-dirty");
  mkdirSync(unbornDirty);
  git(unbornDirty, ["init", "-b", "main"]);
  git(unbornDirty, ["remote", "add", "origin", remote]);
  writeText(unbornDirty, "src/draft.ts", "export const draft = 1;\n");
  const rDirty = await checkpointLocalWork(
    store,
    {
      environmentId: "env",
      projectId: "unborn-dirty",
      root: unbornDirty,
      threadId: "t1",
      runId: "r1",
    },
    "start",
  );
  assert.equal(rDirty.syncStatus, "dirty");
  assert.equal(rDirty.synced, false);
  assert.equal(rDirty.git?.unborn, true);
  assert.equal(
    readFileSync(join(unbornDirty, "src/draft.ts"), "utf8"),
    "export const draft = 1;\n",
  );
  assert.equal(
    snapshotFileText(store, rDirty.snapshotId, "src/draft.ts"),
    "export const draft = 1;\n",
  );

  // Remote-less unborn repo
  const unbornLocalOnly = join(temp, "unborn-local");
  mkdirSync(unbornLocalOnly);
  git(unbornLocalOnly, ["init", "-b", "main"]);
  const rEmpty = await checkpointLocalWork(
    store,
    {
      environmentId: "env",
      projectId: "unborn-local",
      root: unbornLocalOnly,
      threadId: "t1",
      runId: "r1",
    },
    "start",
  );
  assert.equal(rEmpty.repoKind, "git");
  assert.equal(rEmpty.syncStatus, "no-remote");
  assert.equal(rEmpty.synced, false);
  assert.equal(rEmpty.git?.unborn, true);
  assert.equal(rEmpty.fileCount, 0);

  // Remote-less committed repo
  const remoteLess = join(temp, "remote-less");
  mkdirSync(remoteLess);
  git(remoteLess, ["init", "-b", "main"]);
  writeText(remoteLess, "index.ts", "console.log('hi');\n");
  git(remoteLess, ["add", "."]);
  git(remoteLess, ["commit", "-m", "init"]);
  const rLocal = await checkpointLocalWork(
    store,
    {
      environmentId: "env",
      projectId: "remote-less",
      root: remoteLess,
      threadId: "t1",
      runId: "r1",
    },
    "start",
  );
  assert.equal(rLocal.repoKind, "git");
  assert.equal(rLocal.syncStatus, "no-remote");
  assert.equal(rLocal.synced, false);
  assert.equal(rLocal.warnings.length, 0);
  assert.equal(snapshotFileText(store, rLocal.snapshotId, "index.ts"), "console.log('hi');\n");
});

test("non-Git projects and nested projects inside a parent Git repo never discover ancestor Git repos", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-nongit-"));
  const store = new Store(join(temp, "data"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  // Parent Git repo behind a disposable remote with a parent-level .gitignore.
  const { seed, local: parentRepo, c1 } = createRemoteAndClone(temp, "parent");
  pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");
  writeText(parentRepo, ".gitignore", "*.parent-ignored\n");

  // Nested project directory with NO `.git` of its own.
  const nested = join(parentRepo, "apps", "nested-app");
  mkdirSync(nested, { recursive: true });
  writeText(nested, ".gitignore", "*.tmp\n");
  writeText(nested, "src/index.ts", "export const nested = 1;\n");
  writeText(nested, "notes.parent-ignored", "keep in nested\n");
  writeText(nested, "scratch.tmp", "ignore me\n");
  writeText(nested, ".env", "SECRET=1\n");
  writeText(nested, ".env.example", "SECRET=\n");
  writeText(nested, "certs/private.key", "PRIVATE\n");
  writeText(nested, "node_modules/pkg/index.js", "module.exports = 1;\n");
  writeText(nested, "dist/bundle.js", "console.log(1);\n");

  const target = {
    environmentId: "env",
    projectId: "nested-proj",
    root: nested,
    threadId: "t1",
    runId: "r1",
  };
  const s1 = await checkpointLocalWork(store, target, "start");
  assert.equal(s1.repoKind, "non-git");
  assert.equal(s1.syncStatus, "not-applicable");
  assert.equal(s1.synced, false);
  assert.equal(s1.git, null);
  // Parent repo must NOT have been discovered or fast-forwarded!
  assert.equal(git(parentRepo, ["rev-parse", "HEAD"]), c1);
  // No .git created inside nested project!
  assert.equal(existsSync(join(nested, ".git")), false);

  const paths = snapshotRecord(store, s1.snapshotId).files.map((f) => f.path);
  assert.deepEqual(paths, [".env.example", ".gitignore", "notes.parent-ignored", "src/index.ts"]);

  // Edit and checkpoint in non-Git project, then verify unchanged reuse.
  writeText(nested, "src/index.ts", "export const nested = 2;\n");
  const s2 = await checkpointLocalWork(store, { ...target, runId: "r2" }, "checkpoint");
  assert.equal(s2.parentSnapshotId, s1.snapshotId);
  assert.equal(s2.baselineSnapshotId, s1.snapshotId);
  assert.equal(s2.reusedSnapshot, false);
  assert.equal(
    snapshotFileText(store, s2.snapshotId, "src/index.ts"),
    "export const nested = 2;\n",
  );

  const s3 = await checkpointLocalWork(store, { ...target, runId: "r3" }, "checkpoint");
  assert.equal(s3.reusedSnapshot, true);
  assert.equal(s3.snapshotId, s2.snapshotId);
});

test("filters deps/secrets/generated artifacts, preserves tracked edits/additions/removals/modes, and compacts deltas", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-filter-"));
  const store = new Store(join(temp, "data"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  const repo = join(temp, "repo");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  writeText(repo, ".gitignore", "*.log\ncustom-gen/\n");
  writeText(repo, "src/index.ts", "export const x = 1;\n");
  writeText(repo, "bin/tool.sh", "#!/bin/sh\necho hi\n");
  chmodSync(join(repo, "bin/tool.sh"), 0o644);
  writeText(repo, "obsolete.ts", "export const old = true;\n");
  writeText(repo, ".env.example", "TOKEN=\n");
  // Mistakenly tracked secret must still be excluded with a warning.
  writeText(repo, ".env", "TOKEN=super-secret\n");
  git(repo, ["add", "."]);
  git(repo, ["commit", "-m", "initial"]);

  // Untracked source vs excluded deps/secrets/generated/ignored + symlink.
  writeText(repo, "src/new-source.ts", "export const added = true;\n");
  writeText(repo, "node_modules/dep/index.js", "export {};\n");
  writeText(repo, "dist/app.js", "compiled\n");
  writeText(repo, "build/out.js", "compiled\n");
  writeText(repo, "coverage/lcov.info", "cov\n");
  writeText(repo, ".next/cache.json", "{}\n");
  writeText(repo, ".venv/bin/python", "bin\n");
  writeText(repo, "__pycache__/mod.pyc", "pyc\n");
  writeText(repo, ".env.local", "SECRET=local\n");
  writeText(repo, "certs/server.pem", "PEM\n");
  writeText(repo, "certs/server.key", "KEY\n");
  writeText(repo, ".npmrc", "//registry/:_authToken=secret\n");
  writeText(repo, "debug.log", "ignored by .gitignore\n");
  writeText(repo, "custom-gen/out.txt", "ignored by .gitignore\n");
  symlinkSync(join(repo, "src/index.ts"), join(repo, "src/link.ts"));

  const statusBefore = git(repo, ["status", "--porcelain"]);
  const headBefore = git(repo, ["rev-parse", "HEAD"]);

  const target = {
    environmentId: "env",
    projectId: "filter-proj",
    root: repo,
    threadId: "t1",
    runId: "r1",
  };
  const s1 = await checkpointLocalWork(store, target, "start");
  assert.equal(git(repo, ["status", "--porcelain"]), statusBefore);
  assert.equal(git(repo, ["rev-parse", "HEAD"]), headBefore);
  assert.equal(s1.excludedTrackedSecretCount, 1);
  assert.equal(s1.skippedUnsupportedCount, 1);
  assert.ok(s1.warnings.some((w) => /tracked secret/i.test(w)));
  assert.ok(s1.warnings.some((w) => /unsupported workspace path/i.test(w)));

  const s1Paths = snapshotRecord(store, s1.snapshotId).files.map((f) => f.path);
  assert.deepEqual(s1Paths, [
    ".env.example",
    ".gitignore",
    "bin/tool.sh",
    "obsolete.ts",
    "src/index.ts",
    "src/new-source.ts",
  ]);

  // Perform tracked edit, mode change, tracked removal (unstaged), and staged addition.
  writeText(repo, "src/index.ts", "export const x = 2;\n");
  chmodSync(join(repo, "bin/tool.sh"), 0o755);
  rmSync(join(repo, "obsolete.ts"));
  writeText(repo, "src/staged.ts", "export const staged = true;\n");
  git(repo, ["add", "src/staged.ts"]);

  const s2 = await checkpointLocalWork(store, { ...target, runId: "r2" }, "checkpoint");
  assert.equal(s2.reusedSnapshot, false);
  assert.equal(s2.parentSnapshotId, s1.snapshotId);
  const s2Files = snapshotRecord(store, s2.snapshotId).files;
  assert.deepEqual(
    s2Files.map((f) => f.path),
    [
      ".env.example",
      ".gitignore",
      "bin/tool.sh",
      "src/index.ts",
      "src/new-source.ts",
      "src/staged.ts",
    ],
  );
  assert.ok((s2Files.find((f) => f.path === "bin/tool.sh")!.mode & 0o111) !== 0);

  // Verify exported patch reproduces edit, addition, removal, and executable mode cleanly.
  const working = materialize(store, s1.snapshotId, temp);
  const patch = exportPatch(store, s1.snapshotId, s2.snapshotId, temp);
  git(working, ["apply", patch]);
  assert.equal(readFileSync(join(working, "src/index.ts"), "utf8"), "export const x = 2;\n");
  assert.equal(
    readFileSync(join(working, "src/staged.ts"), "utf8"),
    "export const staged = true;\n",
  );
  assert.equal(existsSync(join(working, "obsolete.ts")), false);
  assert.ok((statSync(join(working, "bin/tool.sh")).mode & 0o111) !== 0);

  // Add enough files to exercise delta compaction in snapshots.ts.
  for (let i = 0; i < 30; i++) writeText(repo, `src/pad-${i}.ts`, `export const p = ${i};\n`);
  const s3 = await checkpointLocalWork(store, { ...target, runId: "r3" }, "checkpoint");
  writeText(repo, "src/pad-0.ts", "export const p = 999;\n");
  const s4 = await checkpointLocalWork(store, { ...target, runId: "r4" }, "checkpoint");
  assert.equal(s4.parentSnapshotId, s3.snapshotId);
  const deltaRow = store
    .statement("SELECT json_type(value, '$.changed') AS kind FROM project_versions WHERE key=?")
    .get(`project-version:snapshot:${s4.snapshotId}`);
  assert.equal(deltaRow?.kind, "array");
});

test("handles overlapping concurrent checkpoints safely and recovers cleanly from failures", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-cp-concurrent-"));
  const store = new Store(join(temp, "data"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });

  const { seed, local } = createRemoteAndClone(temp, "race");
  const c2 = pushCommit(seed, "src/app.ts", "export const version = 2;\n", "c2");

  // First verify failure leaves no poisoned lock or partial state.
  await assert.rejects(
    () =>
      checkpointLocalWork(
        store,
        {
          environmentId: "env",
          projectId: "race-proj",
          root: join(temp, "missing-dir"),
          threadId: "t0",
          runId: "r0",
        },
        "start",
      ),
    /does not exist/i,
  );
  assert.equal(localCheckpointStatus(store, "env", "race-proj"), null);

  // Overlapping start calls on the same checkout must serialize without Git lock collisions.
  const starts = await Promise.all([
    checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "race-proj", root: local, threadId: "t1", runId: "r1" },
      "start",
    ),
    checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "race-proj", root: local, threadId: "t2", runId: "r2" },
      "start",
    ),
    checkpointLocalWork(
      store,
      { environmentId: "env", projectId: "race-proj", root: local, threadId: "t3", runId: "r3" },
      "start",
    ),
  ]);

  assert.equal(git(local, ["rev-parse", "HEAD"]), c2);
  const sortedByRev = [...starts].sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    sortedByRev.map((r) => r.revision),
    [1, 2, 3],
  );
  assert.equal(sortedByRev[0]!.syncStatus, "fast-forwarded");
  assert.equal(sortedByRev[0]!.synced, true);
  assert.equal(sortedByRev[1]!.syncStatus, "up-to-date");
  assert.equal(sortedByRev[1]!.reusedSnapshot, true);
  assert.equal(sortedByRev[2]!.syncStatus, "up-to-date");
  assert.equal(sortedByRev[2]!.reusedSnapshot, true);
  assert.equal(sortedByRev[0]!.snapshotId, sortedByRev[2]!.snapshotId);

  // Overlapping checkpoints while files are mutated sequentially across staggered triggers.
  const p1 = checkpointLocalWork(
    store,
    { environmentId: "env", projectId: "race-proj", root: local, threadId: "w1", runId: "c1" },
    "checkpoint",
  );
  writeText(local, "src/edit-a.ts", "export const a = 1;\n");
  const p2 = checkpointLocalWork(
    store,
    { environmentId: "env", projectId: "race-proj", root: local, threadId: "w2", runId: "c2" },
    "checkpoint",
  );
  writeText(local, "src/edit-b.ts", "export const b = 2;\n");
  const p3 = checkpointLocalWork(
    store,
    { environmentId: "env", projectId: "race-proj", root: local, threadId: "w3", runId: "c3" },
    "checkpoint",
  );
  const checkpoints = await Promise.all([p1, p2, p3]);
  const ordered = [...checkpoints].sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    ordered.map((r) => r.revision),
    [4, 5, 6],
  );

  // Final checkpoint must contain both edits and maintain one unbroken linear parent chain.
  const finalStatus = localCheckpointStatus(store, "env", "race-proj");
  assert.ok(finalStatus);
  assert.equal(finalStatus.revision, 6);
  assert.equal(
    snapshotFileText(store, finalStatus.headSnapshotId, "src/edit-a.ts"),
    "export const a = 1;\n",
  );
  assert.equal(
    snapshotFileText(store, finalStatus.headSnapshotId, "src/edit-b.ts"),
    "export const b = 2;\n",
  );

  const chain: string[] = [];
  for (let cursor: string | null = finalStatus.headSnapshotId; cursor;) {
    chain.push(cursor);
    cursor = snapshotRecord(store, cursor).parent;
  }
  assert.equal(chain[chain.length - 1], finalStatus.earliestSnapshotId);
  assert.deepEqual(listLocalCheckpointSnapshotIds(store, "env", "race-proj"), chain);

  // Simulated mid-transaction failure rolls back cleanly without poisoning the lock or corrupting state.
  writeText(local, "src/after-fail.ts", "export const recovered = true;\n");
  const originalSet = store.set.bind(store);
  let failOnce = true;
  store.set = (key: string, value: unknown) => {
    if (failOnce && key.startsWith("foundry-local-checkpoint:")) {
      failOnce = false;
      throw new Error("Simulated SQLite write failure");
    }
    originalSet(key, value);
  };
  try {
    await assert.rejects(
      () =>
        checkpointLocalWork(
          store,
          {
            environmentId: "env",
            projectId: "race-proj",
            root: local,
            threadId: "w4",
            runId: "c4",
          },
          "checkpoint",
        ),
      /Simulated SQLite write failure/,
    );
  } finally {
    store.set = originalSet;
  }
  assert.equal(localCheckpointStatus(store, "env", "race-proj")?.revision, 6);
  const recovered = await checkpointLocalWork(
    store,
    { environmentId: "env", projectId: "race-proj", root: local, threadId: "w4", runId: "c5" },
    "checkpoint",
  );
  assert.equal(recovered.revision, 7);
  assert.equal(recovered.parentSnapshotId, finalStatus.headSnapshotId);
  assert.equal(
    snapshotFileText(store, recovered.snapshotId, "src/after-fail.ts"),
    "export const recovered = true;\n",
  );
});

test("discarding a local project's history keeps its files, stops its worker and preserves another project's checkpoints", async (t) => {
  const temp = mkdtempSync(join(tmpdir(), "foundry-local-discard-"));
  const store = new Store(join(temp, "store"));
  t.after(() => {
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });
  const { resetFoundry } = await import("../foundry/reset.ts");
  const root = join(temp, "app");
  const actor = {
    environmentId: "env",
    projectId: "app",
    root,
    managedRoot: join(temp, "private"),
  };
  writeText(root, "index.ts", "work\n");
  const target = { ...actor, threadId: "worker", runId: "run" };
  await checkpointLocalWork(store, target, "start");
  const otherRoot = join(temp, "other");
  writeText(otherRoot, "index.ts", "work\n");
  const other = await checkpointLocalWork(
    store,
    { ...target, projectId: "other", root: otherRoot },
    "start",
  );
  const lane = 'foundry-local-worker:["env","worker"]';
  store.set(lane, { projectId: actor.projectId, root, taskId: "task" });
  const result = await resetFoundry(
    store,
    "reset-receipt",
    actor,
    () => {},
    async (_, owners) => {
      assert.deepEqual(owners, ["worker"]);
    },
  );
  assert.deepEqual(result.retained, []);
  assert.equal(localCheckpointStatus(store, "env", "app"), null);
  assert.equal(store.get(lane), null);
  assert.equal(readFileSync(join(root, "index.ts"), "utf8"), "work\n");
  assert.equal(snapshotFileText(store, other.snapshotId, "index.ts"), "work\n");
});
