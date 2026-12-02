// Durable local checkout checkpoints backed by Foundry's content-addressed snapshot store.
// Workers operate directly in the registered local project directory; this module records
// immutable source-only checkpoints and safely fast-forwards clean local `main` at new baselines.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Store } from "../src/store.ts";
import {
  chunkSize,
  importFile,
  projectPath,
  saveSnapshot,
  snapshotRecord,
  type ProjectSnapshot,
} from "./snapshots.ts";

const execFileAsync = promisify(execFile);

export const localCheckpointPrefix = "foundry-local-checkpoint:";
export const localCheckpointKey = (environmentId: string, projectId: string) =>
  localCheckpointPrefix + JSON.stringify([environmentId, projectId]);

export type LocalCheckpointTarget = {
  environmentId: string;
  projectId: string;
  root: string;
  threadId: string;
  runId: string;
};

export type LocalCheckpointReason = "start" | "checkpoint";

export type LocalRepoKind = "git" | "non-git";

export type LocalMainSyncStatus =
  | "not-applicable"
  | "no-remote"
  | "no-remote-main"
  | "up-to-date"
  | "fast-forwarded"
  | "dirty"
  | "ahead"
  | "diverged"
  | "other-branch"
  | "detached-head"
  | "git-operation-in-progress"
  | "remote-unavailable"
  | "sync-blocked";

export type LocalGitState = {
  branch: string | null;
  headCommit: string | null;
  localMainCommit: string | null;
  remoteMainCommit: string | null;
  trackingMainCommit: string | null;
  previousHeadCommit: string | null;
  dirty: boolean;
  unborn: boolean;
  detached: boolean;
  gitOperation: string | null;
};

export type LocalCheckpointBaseInfo = {
  snapshotId: string;
  commit: string | null;
  branch: string | null;
  remoteMainCommit: string | null;
  previousHeadCommit: string | null;
  dirty: boolean;
};

export type LocalCheckpointHistoryEntry = {
  seq: number;
  snapshotId: string;
  parentSnapshotId: string | null;
  baselineSnapshotId: string;
  reason: LocalCheckpointReason;
  threadId: string;
  runId: string;
  at: string;
  lastAt?: string;
  occurrences?: number;
  reusedSnapshot: boolean;
  newBaseline: boolean;
  fileCount: number;
  repoKind: LocalRepoKind;
  syncStatus: LocalMainSyncStatus;
  synced: boolean;
  headCommit: string | null;
  branch: string | null;
  dirty: boolean;
  warnings: string[];
};

export type LocalCheckpointState = {
  version: 1;
  environmentId: string;
  projectId: string;
  root: string;
  repoKind: LocalRepoKind;
  revision: number;
  checkpointCount: number;
  earliestSnapshotId: string;
  baselineSnapshotId: string;
  baselineCommit: string | null;
  baselineBranch: string | null;
  baselineDirty: boolean;
  headSnapshotId: string;
  syncStatus: LocalMainSyncStatus;
  synced: boolean;
  git: LocalGitState | null;
  warnings: string[];
  updatedAt: string;
  history: LocalCheckpointHistoryEntry[];
};

export type LocalCheckpointResult = {
  snapshotId: string;
  parentSnapshotId: string | null;
  baselineSnapshotId: string;
  reusedSnapshot: boolean;
  newBaseline: boolean;
  revision: number;
  reason: LocalCheckpointReason;
  root: string;
  repoKind: LocalRepoKind;
  syncStatus: LocalMainSyncStatus;
  synced: boolean;
  base: LocalCheckpointBaseInfo;
  git: LocalGitState | null;
  fileCount: number;
  skippedUnsupportedCount: number;
  excludedTrackedSecretCount: number;
  warnings: string[];
  at: string;
};

export type LocalCheckpointStatus = {
  environmentId: string;
  projectId: string;
  root: string;
  repoKind: LocalRepoKind;
  revision: number;
  checkpointCount: number;
  earliestSnapshotId: string;
  baselineSnapshotId: string;
  headSnapshotId: string;
  syncStatus: LocalMainSyncStatus;
  synced: boolean;
  base: LocalCheckpointBaseInfo;
  git: LocalGitState | null;
  warnings: string[];
  updatedAt: string;
  latest: LocalCheckpointHistoryEntry | null;
};

type SnapshotEntry = ProjectSnapshot["files"][number];

const MAX_INLINE_HISTORY = 200;
const MAX_SCAN_ATTEMPTS = 3;
const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER = 32 * 1024 * 1024;
const COMMIT_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REMOTE_PROTOCOLS = "file:https:http:ssh:git";

const ALWAYS_EXCLUDED_DIRS = new Set([".git", "node_modules"]);
const GENERATED_EXCLUDED_DIRS = new Set([
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".output",
  ".cache",
  ".turbo",
  ".vite",
  ".parcel-cache",
  ".convex",
  ".vercel",
  ".netlify",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".venv",
  "venv",
  ".tox",
  "target",
  ".gradle",
]);

const SAFE_ENV_TEMPLATE_RE = /^\.env\.(?:example|sample|template)(?:\.[^/]+)?$/i;
const SECRET_BASENAME_RE =
  /^(?:\.env(?:\..+)?|\.npmrc|\.envrc|\.netrc|\.pypirc|id_rsa|id_ed25519|id_ecdsa|id_dsa|.*\.(?:pem|key|p8|p12|pfx|jks|keystore))$/i;

const GIT_LS_UNTRACKED_EXCLUDES = [...ALWAYS_EXCLUDED_DIRS, ...GENERATED_EXCLUDED_DIRS]
  .map((dir) => `--exclude=${dir}/`)
  .concat([
    "--exclude=.DS_Store",
    "--exclude=.npmrc",
    "--exclude=.envrc",
    "--exclude=.netrc",
    "--exclude=.pypirc",
    "--exclude=*.pem",
    "--exclude=*.key",
    "--exclude=*.p8",
    "--exclude=*.p12",
    "--exclude=*.pfx",
    "--exclude=*.jks",
    "--exclude=*.keystore",
  ]);

const GIT_OPERATION_MARKERS: readonly [file: string, label: string][] = [
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
  ["BISECT_LOG", "bisect"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["sequencer", "sequencer"],
  ["index.lock", "index-lock"],
  ["HEAD.lock", "head-lock"],
];

// In-process async lock chains prevent overlapping callers from colliding on Git locks or
// forking the snapshot parent chain. Locks are acquired in sorted key order to prevent deadlock.
const activeLocks = new Map<string, Promise<void>>();

async function withLocks<T>(keys: readonly string[], fn: () => Promise<T>): Promise<T> {
  const ordered = [...new Set(keys)].sort();
  const releases: (() => void)[] = [];
  try {
    for (const key of ordered) {
      let release!: () => void;
      const tail = new Promise<void>((resolvePromise) => {
        release = resolvePromise;
      });
      const prev = activeLocks.get(key) ?? Promise.resolve();
      const next = prev.then(() => tail);
      activeLocks.set(key, next);
      releases.push(() => {
        release();
        if (activeLocks.get(key) === next) activeLocks.delete(key);
      });
      await prev;
    }
    return await fn();
  } finally {
    for (let i = releases.length - 1; i >= 0; i--) releases[i]!();
  }
}

function shortSha(sha: string | null): string {
  return sha ? sha.slice(0, 12) : "none";
}

function validateNonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid local checkpoint ${label}.`);
  }
  return value.trim();
}

function resolveProjectRoot(root: string): string {
  const raw = validateNonEmpty(root, "root");
  const stat = lstatSync(raw, { throwIfNoEntry: false });
  if (!stat) throw new Error(`Project root does not exist: ${raw}`);
  const canonical = realpathSync.native(raw);
  const canonicalStat = lstatSync(canonical, { throwIfNoEntry: false });
  if (!canonicalStat?.isDirectory()) {
    throw new Error(`Project root must be a directory: ${raw}`);
  }
  return canonical;
}

function gitEnv(root: string, protocols: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_")) delete env[key];
  }
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_ALLOW_PROTOCOL = protocols;
  env.GIT_CEILING_DIRECTORIES = dirname(root);
  env.LC_ALL = "C";
  return env;
}

type GitRunOptions = {
  readonly?: boolean;
  protocols?: string;
  buffer?: boolean;
};

async function runGit(
  cwd: string,
  args: readonly string[],
  options: GitRunOptions & { buffer: true },
): Promise<Buffer>;
async function runGit(
  cwd: string,
  args: readonly string[],
  options?: GitRunOptions & { buffer?: false },
): Promise<string>;
async function runGit(
  cwd: string,
  args: readonly string[],
  options: GitRunOptions = {},
): Promise<string | Buffer> {
  const fullArgs = [
    ...(options.readonly === false ? [] : ["--no-optional-locks"]),
    "-c",
    "core.hooksPath=/dev/null",
    ...args,
  ];
  const env = gitEnv(cwd, options.protocols ?? "");
  if (options.buffer) {
    const result = await execFileAsync("git", fullArgs, {
      cwd,
      env,
      encoding: "buffer",
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return result.stdout;
  }
  const result = await execFileAsync("git", fullArgs, {
    cwd,
    env,
    encoding: "utf8",
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
  });
  return result.stdout;
}

function gitErrorText(error: unknown): string {
  if (!error || typeof error !== "object") return String(error ?? "");
  const stderr = (error as { stderr?: string | Buffer }).stderr;
  if (Buffer.isBuffer(stderr)) return stderr.toString("utf8");
  if (typeof stderr === "string") return stderr;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Only recognize a Git repository rooted directly at `canonicalRoot`.
 * Never walk ancestor directories for a nested project without its own `.git` entry.
 */
async function detectDirectGitRoot(canonicalRoot: string): Promise<string | null> {
  const dotGit = lstatSync(join(canonicalRoot, ".git"), { throwIfNoEntry: false });
  if (!dotGit || (!dotGit.isDirectory() && !dotGit.isFile())) return null;
  try {
    const [top, prefix, gitDir] = await Promise.all([
      runGit(canonicalRoot, ["rev-parse", "--show-toplevel"]),
      runGit(canonicalRoot, ["rev-parse", "--show-prefix"]),
      runGit(canonicalRoot, ["rev-parse", "--absolute-git-dir"]),
    ]);
    if (prefix.trim() !== "") return null;
    if (realpathSync.native(top.trim()) !== canonicalRoot) return null;
    return gitDir.trim();
  } catch {
    return null;
  }
}

async function readRefCommit(root: string, ref: string): Promise<string | null> {
  try {
    const sha = (
      await runGit(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    ).trim();
    return COMMIT_SHA_RE.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

async function hasCommitObject(root: string, commit: string): Promise<boolean> {
  try {
    await runGit(root, ["--no-replace-objects", "cat-file", "-e", `${commit}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

async function isAncestor(root: string, older: string, newer: string): Promise<boolean> {
  try {
    await runGit(root, ["merge-base", "--is-ancestor", older, newer]);
    return true;
  } catch {
    return false;
  }
}

function detectGitOperation(gitDir: string): string | null {
  for (const [marker, label] of GIT_OPERATION_MARKERS) {
    if (existsSync(resolve(gitDir, marker))) return label;
  }
  return null;
}

type LocalGitSnapshot = {
  branch: string | null;
  headCommit: string | null;
  localMainCommit: string | null;
  trackingMainCommit: string | null;
  dirty: boolean;
  unborn: boolean;
  detached: boolean;
  gitOperation: string | null;
};

async function readLocalGitState(root: string, gitDir: string): Promise<LocalGitSnapshot> {
  const gitOperation = detectGitOperation(gitDir);
  let branch: string | null = null;
  try {
    const ref = (await runGit(root, ["symbolic-ref", "--quiet", "HEAD"])).trim();
    if (ref.startsWith("refs/heads/")) branch = ref.slice("refs/heads/".length);
  } catch {
    branch = null;
  }
  const [headCommit, localMainCommit, trackingMainCommit, statusBytes] = await Promise.all([
    readRefCommit(root, "HEAD"),
    readRefCommit(root, "refs/heads/main"),
    readRefCommit(root, "refs/remotes/origin/main"),
    runGit(root, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"], { buffer: true }),
  ]);
  const unborn = headCommit === null && branch !== null;
  const detached = headCommit !== null && branch === null;
  const dirty = statusBytes.length > 0;
  return {
    branch,
    headCommit,
    localMainCommit,
    trackingMainCommit,
    dirty,
    unborn,
    detached,
    gitOperation,
  };
}

async function hasOriginRemote(root: string): Promise<boolean> {
  try {
    const remotes = (await runGit(root, ["remote"]))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    return remotes.includes("origin");
  } catch {
    return false;
  }
}

type RemoteMainProbe = { ok: true; commit: string | null } | { ok: false };

async function probeOriginMain(root: string): Promise<RemoteMainProbe> {
  try {
    const out = await runGit(root, ["ls-remote", "--", "origin", "refs/heads/main"], {
      protocols: REMOTE_PROTOCOLS,
    });
    for (const line of out.split("\n")) {
      const match = /^([0-9a-f]{40}|[0-9a-f]{64})\trefs\/heads\/main$/.exec(line.trim());
      if (match) return { ok: true, commit: match[1]! };
    }
    return { ok: true, commit: null };
  } catch {
    return { ok: false };
  }
}

async function fetchOriginMainObjects(root: string): Promise<{ ok: true } | { ok: false }> {
  try {
    // `--refmap=` + `--no-write-fetch-head` fetches objects only, leaving all local and
    // remote-tracking refs untouched until ancestry and safety checks pass.
    await runGit(
      root,
      [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--refmap=",
        "--",
        "origin",
        "refs/heads/main",
      ],
      { readonly: false, protocols: REMOTE_PROTOCOLS },
    );
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function updateTrackingOriginMainSafe(
  root: string,
  targetCommit: string,
  previousTracking: string | null,
): Promise<void> {
  if (previousTracking === targetCommit) return;
  try {
    if (previousTracking === null) {
      await runGit(root, ["update-ref", "refs/remotes/origin/main", targetCommit, ""], {
        readonly: false,
      });
      return;
    }
    if (await isAncestor(root, previousTracking, targetCommit)) {
      await runGit(
        root,
        ["update-ref", "refs/remotes/origin/main", targetCommit, previousTracking],
        { readonly: false },
      );
    }
  } catch {
    // Compare-and-swap refusal or non-FF tracking ref: never force-update.
  }
}

async function findIncomingPathCollision(
  root: string,
  headCommit: string | null,
  targetCommit: string,
): Promise<string | null> {
  const output = headCommit
    ? await runGit(
        root,
        ["diff", "--name-only", "--diff-filter=A", "-z", headCommit, targetCommit],
        {
          buffer: true,
        },
      )
    : await runGit(root, ["ls-tree", "-r", "--name-only", "-z", targetCommit], { buffer: true });
  const { valid } = splitNullSeparatedUtf8(output);
  for (const relPath of valid) {
    if (!relPath) continue;
    if (lstatSync(join(root, relPath), { throwIfNoEntry: false })) {
      return relPath;
    }
    const parts = relPath.split("/");
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join("/");
      const prefixStat = lstatSync(join(root, prefix), { throwIfNoEntry: false });
      if (prefixStat && !prefixStat.isDirectory()) return prefix;
    }
  }
  return null;
}

type SyncOutcome = {
  syncStatus: LocalMainSyncStatus;
  synced: boolean;
  git: LocalGitState;
  warnings: string[];
};

async function evaluateAndSyncGitMain(
  root: string,
  gitDir: string,
  reason: LocalCheckpointReason,
): Promise<SyncOutcome> {
  const initial = await readLocalGitState(root, gitDir);
  const warnings: string[] = [];

  const finalize = (
    syncStatus: LocalMainSyncStatus,
    synced: boolean,
    state: LocalGitSnapshot,
    remoteMainCommit: string | null,
    previousHeadCommit: string | null = null,
  ): SyncOutcome => ({
    syncStatus,
    synced,
    git: {
      ...state,
      remoteMainCommit,
      previousHeadCommit,
    },
    warnings,
  });

  if (reason === "checkpoint") {
    return finalize("not-applicable", false, initial, null);
  }

  if (initial.gitOperation) {
    warnings.push(
      `Active Git operation (${initial.gitOperation}) in progress; skipped remote main check and preserved checkout as-is.`,
    );
    return finalize("git-operation-in-progress", false, initial, null);
  }

  if (!(await hasOriginRemote(root))) {
    return finalize("no-remote", false, initial, null);
  }

  const probe = await probeOriginMain(root);
  if (!probe.ok) {
    warnings.push(
      "Could not verify remote 'origin/main'; preserved local checkout without syncing.",
    );
    return finalize("remote-unavailable", false, initial, null);
  }

  let remoteMainCommit = probe.commit;
  if (!remoteMainCommit) {
    warnings.push("Remote 'origin' does not have a 'main' branch; skipped main sync.");
    return finalize("no-remote-main", false, initial, null);
  }

  if (initial.detached) {
    warnings.push(
      `Checkout is on a detached HEAD (${shortSha(initial.headCommit)}); skipped syncing with origin/main (${shortSha(remoteMainCommit)}). Switch to clean 'main' to fast-forward.`,
    );
    return finalize("detached-head", false, initial, remoteMainCommit);
  }

  if (initial.branch !== "main") {
    const dirtyNote = initial.dirty ? " with uncommitted changes" : "";
    const diffNote =
      initial.localMainCommit !== remoteMainCommit
        ? ` Local 'main' (${shortSha(initial.localMainCommit)}) differs from 'origin/main' (${shortSha(remoteMainCommit)}).`
        : "";
    warnings.push(
      `Checkout is on branch '${initial.branch ?? "unknown"}'${dirtyNote} instead of 'main'; skipped syncing main to avoid switching branches or modifying active work.${diffNote}`,
    );
    return finalize("other-branch", false, initial, remoteMainCommit);
  }

  if (initial.dirty) {
    let relation = "";
    if (initial.headCommit === remoteMainCommit) {
      relation = " Local 'main' already matches 'origin/main'.";
    } else if (initial.unborn) {
      relation = ` Local 'main' is unborn while 'origin/main' is at ${shortSha(remoteMainCommit)}.`;
    } else if (initial.headCommit && (await hasCommitObject(root, remoteMainCommit))) {
      if (await isAncestor(root, initial.headCommit, remoteMainCommit)) {
        relation = ` Local 'main' (${shortSha(initial.headCommit)}) is behind 'origin/main' (${shortSha(remoteMainCommit)}).`;
      } else if (await isAncestor(root, remoteMainCommit, initial.headCommit)) {
        relation = ` Local 'main' (${shortSha(initial.headCommit)}) is ahead of 'origin/main' (${shortSha(remoteMainCommit)}).`;
      } else {
        relation = ` Local 'main' (${shortSha(initial.headCommit)}) has diverged from 'origin/main' (${shortSha(remoteMainCommit)}).`;
      }
    } else {
      relation = ` Local 'main' (${shortSha(initial.headCommit)}) differs from 'origin/main' (${shortSha(remoteMainCommit)}).`;
    }
    warnings.push(
      `Working tree has uncommitted changes on 'main'; preserved active edits without syncing.${relation}`,
    );
    return finalize("dirty", false, initial, remoteMainCommit);
  }

  // Checked out on clean `main` (normal or clean unborn).
  if (initial.headCommit === remoteMainCommit) {
    return finalize("up-to-date", false, initial, remoteMainCommit);
  }

  // Ensure the verified remote main commit object is available locally before ancestry check.
  if (!(await hasCommitObject(root, remoteMainCommit))) {
    const fetched = await fetchOriginMainObjects(root);
    if (!fetched.ok) {
      warnings.push(
        "Could not fetch verified remote 'origin/main'; preserved local checkout without syncing.",
      );
      return finalize("remote-unavailable", false, initial, remoteMainCommit);
    }
    if (!(await hasCommitObject(root, remoteMainCommit))) {
      // Remote `origin/main` may have advanced between ls-remote and fetch; re-verify once.
      const recheck = await probeOriginMain(root);
      if (!recheck.ok || !recheck.commit || !(await hasCommitObject(root, recheck.commit))) {
        warnings.push(
          "Could not verify the fetched commit for 'origin/main'; preserved local checkout without syncing.",
        );
        return finalize("remote-unavailable", false, initial, remoteMainCommit);
      }
      remoteMainCommit = recheck.commit;
      if (initial.headCommit === remoteMainCommit) {
        return finalize("up-to-date", false, initial, remoteMainCommit);
      }
    }
  }

  // Check for remote history rewrite (non-fast-forward relative to local tracking ref).
  if (
    initial.trackingMainCommit &&
    initial.trackingMainCommit !== remoteMainCommit &&
    !(await isAncestor(root, initial.trackingMainCommit, remoteMainCommit))
  ) {
    warnings.push(
      `Remote 'origin/main' (${shortSha(remoteMainCommit)}) diverged from previously tracked 'origin/main' (${shortSha(initial.trackingMainCommit)}); skipped sync without forcing.`,
    );
    return finalize("diverged", false, initial, remoteMainCommit);
  }

  if (initial.headCommit) {
    if (await isAncestor(root, remoteMainCommit, initial.headCommit)) {
      warnings.push(
        `Local 'main' (${shortSha(initial.headCommit)}) is ahead of 'origin/main' (${shortSha(remoteMainCommit)}); skipped fast-forward sync.`,
      );
      return finalize("ahead", false, initial, remoteMainCommit);
    }
    if (!(await isAncestor(root, initial.headCommit, remoteMainCommit))) {
      warnings.push(
        `Local 'main' (${shortSha(initial.headCommit)}) has diverged from 'origin/main' (${shortSha(remoteMainCommit)}); skipped fast-forward sync.`,
      );
      return finalize("diverged", false, initial, remoteMainCommit);
    }
  }

  // Re-verify cleanliness and HEAD right before fast-forwarding to avoid racing local edits.
  const preMerge = await readLocalGitState(root, gitDir);
  if (preMerge.gitOperation) {
    warnings.push(
      `Active Git operation (${preMerge.gitOperation}) appeared before sync; skipped fast-forward.`,
    );
    return finalize("git-operation-in-progress", false, preMerge, remoteMainCommit);
  }
  if (preMerge.branch !== "main" || preMerge.headCommit !== initial.headCommit) {
    warnings.push("Checkout branch or HEAD changed before sync; skipped fast-forward.");
    return finalize(
      preMerge.detached
        ? "detached-head"
        : preMerge.branch !== "main"
          ? "other-branch"
          : "sync-blocked",
      false,
      preMerge,
      remoteMainCommit,
    );
  }
  if (preMerge.dirty) {
    warnings.push(
      "Working tree became dirty before sync; preserved uncommitted edits without fast-forwarding.",
    );
    return finalize("dirty", false, preMerge, remoteMainCommit);
  }

  // Git's `merge --ff-only` can silently overwrite ignored files when the remote adds a tracked
  // file at the same path. Guard against colliding untracked/ignored local files first.
  const collidingPath = await findIncomingPathCollision(root, initial.headCommit, remoteMainCommit);
  if (collidingPath) {
    warnings.push(
      `Could not fast-forward local 'main' to 'origin/main' (${shortSha(remoteMainCommit)}) because an untracked or ignored file would be overwritten (${collidingPath}); preserved local files.`,
    );
    return finalize("sync-blocked", false, preMerge, remoteMainCommit);
  }

  try {
    await runGit(root, ["-c", "merge.ff=only", "merge", "--ff-only", "--", remoteMainCommit], {
      readonly: false,
    });
  } catch (error) {
    const errText = gitErrorText(error);
    const afterFailure = await readLocalGitState(root, gitDir);
    const reasonHint = /untracked working tree files would be overwritten/i.test(errText)
      ? "an untracked or ignored file would be overwritten"
      : /index\.lock|Unable to create .*\.lock/i.test(errText)
        ? "another Git process holds a repository lock"
        : "Git refused a fast-forward merge";
    warnings.push(
      `Could not fast-forward local 'main' to 'origin/main' (${shortSha(remoteMainCommit)}) because ${reasonHint}; preserved local files.`,
    );
    return finalize("sync-blocked", false, afterFailure, remoteMainCommit);
  }

  const afterMerge = await readLocalGitState(root, gitDir);
  if (afterMerge.headCommit !== remoteMainCommit) {
    warnings.push(
      `Fast-forward verification mismatch: expected 'main' at ${shortSha(remoteMainCommit)} but observed ${shortSha(afterMerge.headCommit)}.`,
    );
    return finalize("sync-blocked", false, afterMerge, remoteMainCommit);
  }

  await updateTrackingOriginMainSafe(root, remoteMainCommit, initial.trackingMainCommit);
  const refreshed = await readLocalGitState(root, gitDir);
  return finalize("fast-forwarded", true, refreshed, remoteMainCommit, initial.headCommit);
}

function isSecretBasename(name: string): boolean {
  return SECRET_BASENAME_RE.test(name) && !SAFE_ENV_TEMPLATE_RE.test(name);
}

function isExcludedTrackedPath(path: string): { excluded: boolean; secret: boolean } {
  const parts = path.split("/");
  const base = parts[parts.length - 1] ?? "";
  for (let i = 0; i < parts.length - 1; i++) {
    if (ALWAYS_EXCLUDED_DIRS.has(parts[i]!.toLowerCase())) {
      return { excluded: true, secret: false };
    }
  }
  if (ALWAYS_EXCLUDED_DIRS.has(base.toLowerCase())) {
    return { excluded: true, secret: false };
  }
  if (isSecretBasename(base)) {
    return { excluded: true, secret: true };
  }
  return { excluded: false, secret: false };
}

function isExcludedUntrackedPath(path: string): boolean {
  const parts = path.split("/");
  const base = parts[parts.length - 1] ?? "";
  if (base === ".DS_Store") return true;
  for (let i = 0; i < parts.length - 1; i++) {
    const lower = parts[i]!.toLowerCase();
    if (ALWAYS_EXCLUDED_DIRS.has(lower) || GENERATED_EXCLUDED_DIRS.has(lower)) {
      return true;
    }
  }
  if (
    ALWAYS_EXCLUDED_DIRS.has(base.toLowerCase()) ||
    GENERATED_EXCLUDED_DIRS.has(base.toLowerCase())
  ) {
    return true;
  }
  if (isSecretBasename(base)) return true;
  return false;
}

function splitNullSeparatedUtf8(buffer: Buffer): { valid: string[]; invalidCount: number } {
  const valid: string[] = [];
  let invalidCount = 0;
  let start = 0;
  for (let i = 0; i <= buffer.length; i++) {
    if (i < buffer.length && buffer[i] !== 0) continue;
    if (i > start) {
      const slice = buffer.subarray(start, i);
      const text = slice.toString("utf8");
      if (Buffer.from(text, "utf8").equals(slice)) {
        valid.push(text);
      } else {
        invalidCount++;
      }
    }
    start = i + 1;
  }
  return { valid, invalidCount };
}

async function readCoreFileMode(root: string): Promise<boolean> {
  try {
    const value = (await runGit(root, ["config", "--bool", "core.filemode"])).trim().toLowerCase();
    return value !== "false";
  } catch {
    return true;
  }
}

type ScannedSourceTree = {
  files: SnapshotEntry[];
  skippedUnsupportedCount: number;
  excludedTrackedSecretCount: number;
};

async function collectCandidatePaths(
  canonicalRoot: string,
  repoKind: LocalRepoKind,
): Promise<{
  candidates: Map<string, { tracked: boolean; stageMode?: string }>;
  coreFileMode: boolean;
  skippedUnsupportedCount: number;
  excludedTrackedSecretCount: number;
}> {
  const candidates = new Map<string, { tracked: boolean; stageMode?: string }>();
  let skippedUnsupportedCount = 0;
  let excludedTrackedSecretCount = 0;

  if (repoKind === "git") {
    const [stageBuf, untrackedBuf, coreFileMode] = await Promise.all([
      runGit(canonicalRoot, ["ls-files", "--stage", "-z", "--", "."], { buffer: true }),
      runGit(
        canonicalRoot,
        [
          "ls-files",
          "--others",
          "--exclude-standard",
          ...GIT_LS_UNTRACKED_EXCLUDES,
          "-z",
          "--",
          ".",
        ],
        { buffer: true },
      ),
      readCoreFileMode(canonicalRoot),
    ]);

    const stageEntries = splitNullSeparatedUtf8(stageBuf);
    skippedUnsupportedCount += stageEntries.invalidCount;
    for (const record of stageEntries.valid) {
      const tab = record.indexOf("\t");
      if (tab < 0) continue;
      const mode = record.slice(0, tab).split(" ")[0] ?? "";
      const name = record.slice(tab + 1);
      if (!name) continue;
      if (mode !== "100644" && mode !== "100755") {
        // Symlinks (120000) and submodules/gitlinks (160000) are not regular files.
        skippedUnsupportedCount++;
        continue;
      }
      const check = isExcludedTrackedPath(name);
      if (check.excluded) {
        if (check.secret) excludedTrackedSecretCount++;
        continue;
      }
      if (!candidates.has(name)) {
        candidates.set(name, { tracked: true, stageMode: mode });
      }
    }

    const untrackedEntries = splitNullSeparatedUtf8(untrackedBuf);
    skippedUnsupportedCount += untrackedEntries.invalidCount;
    for (const name of untrackedEntries.valid) {
      if (!name || candidates.has(name)) continue;
      if (isExcludedUntrackedPath(name)) continue;
      candidates.set(name, { tracked: false });
    }

    return { candidates, coreFileMode, skippedUnsupportedCount, excludedTrackedSecretCount };
  }

  // Non-Git project: use a disposable bare git-dir in tmpdir for `.gitignore` matching
  // without initializing or writing anything inside the project directory.
  const metadata = mkdtempSync(join(tmpdir(), "tot-local-checkpoint-"));
  try {
    await runGit(metadata, ["init", "--quiet", "--bare", "--template=", metadata], {
      readonly: false,
    });
    const listing = await runGit(
      canonicalRoot,
      [
        "--git-dir",
        metadata,
        "--work-tree",
        canonicalRoot,
        "ls-files",
        "--others",
        "--exclude-standard",
        ...GIT_LS_UNTRACKED_EXCLUDES,
        "-z",
        "--",
        ".",
      ],
      { buffer: true },
    );
    const parsed = splitNullSeparatedUtf8(listing);
    skippedUnsupportedCount += parsed.invalidCount;
    for (const name of parsed.valid) {
      if (!name || candidates.has(name)) continue;
      if (isExcludedUntrackedPath(name)) continue;
      candidates.set(name, { tracked: false });
    }
    return {
      candidates,
      coreFileMode: true,
      skippedUnsupportedCount,
      excludedTrackedSecretCount: 0,
    };
  } finally {
    rmSync(metadata, { recursive: true, force: true });
  }
}

const byPath = (a: SnapshotEntry, b: SnapshotEntry) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

function isTransientFileScanError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: string }).code;
  if (code === "ENOENT" || code === "ELOOP") return true;
  return error instanceof Error && error.message.startsWith("Source changed during import:");
}

function importCandidateFiles(
  store: Store,
  canonicalRoot: string,
  candidates: ReadonlyMap<string, { tracked: boolean; stageMode?: string }>,
  coreFileMode: boolean,
  initialSkipped: number,
  excludedTrackedSecretCount: number,
  sharedBuffer: Buffer,
): ScannedSourceTree {
  let skippedUnsupportedCount = initialSkipped;
  const files: SnapshotEntry[] = [];

  for (const [rawPath, meta] of candidates) {
    let normalizedPath: string;
    try {
      normalizedPath = projectPath(rawPath);
    } catch {
      skippedUnsupportedCount++;
      continue;
    }
    const absPath = join(canonicalRoot, normalizedPath);
    const stat = lstatSync(absPath, { throwIfNoEntry: false });
    if (!stat) {
      // Tracked deletion on disk (or file removed concurrently): omit from snapshot.
      continue;
    }
    if (!stat.isFile()) {
      skippedUnsupportedCount++;
      continue;
    }
    const parentDir = dirname(absPath);
    let canonicalParent: string;
    try {
      canonicalParent = realpathSync.native(parentDir);
    } catch {
      continue;
    }
    if (canonicalParent !== parentDir) {
      // Path traverses a symlink inside the workspace.
      skippedUnsupportedCount++;
      continue;
    }
    const entry = importFile(store, canonicalRoot, normalizedPath, sharedBuffer);
    if (!coreFileMode && meta.tracked && meta.stageMode) {
      entry.mode = meta.stageMode === "100755" ? 0o755 : 0o644;
    }
    files.push(entry);
  }

  files.sort(byPath);
  return { files, skippedUnsupportedCount, excludedTrackedSecretCount };
}

function filesEqual(a: readonly SnapshotEntry[], b: readonly SnapshotEntry[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.path !== right.path || left.blob !== right.blob || left.mode !== right.mode) {
      return false;
    }
  }
  return true;
}

function formatSnapshotReason(
  reason: LocalCheckpointReason,
  syncStatus: LocalMainSyncStatus,
): string {
  return reason === "start" ? `local-start:${syncStatus}` : "local-checkpoint";
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function appendHistoryEntry(
  existing: readonly LocalCheckpointHistoryEntry[],
  entry: LocalCheckpointHistoryEntry,
): LocalCheckpointHistoryEntry[] {
  const next = existing.slice();
  const tail = next[next.length - 1];
  if (
    tail &&
    entry.reusedSnapshot &&
    !entry.newBaseline &&
    tail.snapshotId === entry.snapshotId &&
    tail.baselineSnapshotId === entry.baselineSnapshotId &&
    tail.reason === entry.reason &&
    tail.threadId === entry.threadId &&
    tail.runId === entry.runId &&
    tail.syncStatus === entry.syncStatus &&
    tail.headCommit === entry.headCommit &&
    tail.branch === entry.branch &&
    tail.dirty === entry.dirty &&
    sameStringList(tail.warnings, entry.warnings)
  ) {
    next[next.length - 1] = {
      ...tail,
      lastAt: entry.at,
      occurrences: (tail.occurrences ?? 1) + 1,
    };
    return next;
  }
  next.push(entry);
  if (next.length > MAX_INLINE_HISTORY) {
    return [next[0]!, ...next.slice(next.length - (MAX_INLINE_HISTORY - 1))];
  }
  return next;
}

function toBaseInfo(state: LocalCheckpointState): LocalCheckpointBaseInfo {
  return {
    snapshotId: state.baselineSnapshotId,
    commit: state.baselineCommit,
    branch: state.baselineBranch,
    remoteMainCommit: state.git?.remoteMainCommit ?? null,
    previousHeadCommit: state.git?.previousHeadCommit ?? null,
    dirty: state.baselineDirty,
  };
}

/**
 * Durable Foundry local checkout checkpoint service.
 *
 * Semantics:
 * - `reason: "start"` checks remote `origin/main` freshness when the direct project root is a
 *   Git repository with an `origin` remote. Only a clean checkout on `main` (including clean
 *   unborn `main`) safely fast-forwards (`--ff-only`, no force/stash/commit/push). Dirty, ahead,
 *   diverged, detached, other-branch, active-Git-op, and unreachable-remote states are preserved
 *   without modifying the working tree and reported with explicit `syncStatus` and warnings.
 * - `reason: "checkpoint"` captures the current source tree without performing any Git writes or
 *   rebasing active edits, preserving the active session baseline.
 * - Projects without a direct `.git` entry at `root` are treated as `non-git` without ancestor
 *   repository discovery.
 * - Identical source trees reuse the existing head snapshot ID instead of writing duplicate
 *   snapshot records; changed trees link linearly to the previous head for delta compaction and
 *   retained history.
 */
export async function checkpointLocalWork(
  store: Store,
  target: LocalCheckpointTarget,
  reason: LocalCheckpointReason,
): Promise<LocalCheckpointResult> {
  const environmentId = validateNonEmpty(target.environmentId, "environmentId");
  const projectId = validateNonEmpty(target.projectId, "projectId");
  const threadId = validateNonEmpty(target.threadId, "threadId");
  const runId = validateNonEmpty(target.runId, "runId");
  if (reason !== "start" && reason !== "checkpoint") {
    throw new Error(`Invalid local checkpoint reason: ${String(reason)}`);
  }

  const canonicalRoot = resolveProjectRoot(target.root);
  const key = localCheckpointKey(environmentId, projectId);

  return withLocks([key, `root:${canonicalRoot}`], async () => {
    const gitDir = await detectDirectGitRoot(canonicalRoot);
    const repoKind: LocalRepoKind = gitDir ? "git" : "non-git";

    const syncOutcome: SyncOutcome | null = gitDir
      ? await evaluateAndSyncGitMain(canonicalRoot, gitDir, reason)
      : null;

    const syncStatus: LocalMainSyncStatus = syncOutcome?.syncStatus ?? "not-applicable";
    const synced = syncOutcome?.synced ?? false;
    const git = syncOutcome?.git ?? null;
    const baseWarnings = syncOutcome?.warnings ?? [];
    const sharedBuffer = Buffer.allocUnsafe(chunkSize);
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_SCAN_ATTEMPTS; attempt++) {
      try {
        const listing = await collectCandidatePaths(canonicalRoot, repoKind);
        return store.transaction(() => {
          const scanned = importCandidateFiles(
            store,
            canonicalRoot,
            listing.candidates,
            listing.coreFileMode,
            listing.skippedUnsupportedCount,
            listing.excludedTrackedSecretCount,
            sharedBuffer,
          );
          const warnings = [...baseWarnings];
          if (scanned.excludedTrackedSecretCount > 0) {
            warnings.push(
              `Excluded ${scanned.excludedTrackedSecretCount} tracked secret file${scanned.excludedTrackedSecretCount === 1 ? "" : "s"} from the Foundry snapshot.`,
            );
          }
          if (scanned.skippedUnsupportedCount > 0) {
            warnings.push(
              `Skipped ${scanned.skippedUnsupportedCount} unsupported workspace path${scanned.skippedUnsupportedCount === 1 ? "" : "s"} (such as symlinks, submodules, or invalid snapshot paths).`,
            );
          }

          const now = new Date().toISOString();
          const previous = store.get<LocalCheckpointState>(key);

          let previousSnapshot: ProjectSnapshot | null = null;
          if (previous?.headSnapshotId) {
            try {
              previousSnapshot = snapshotRecord(store, previous.headSnapshotId);
            } catch {
              previousSnapshot = null;
            }
          }

          let snapshotId: string;
          let parentSnapshotId: string | null;
          let reusedSnapshot: boolean;

          if (previous && previousSnapshot && filesEqual(previousSnapshot.files, scanned.files)) {
            snapshotId = previous.headSnapshotId;
            parentSnapshotId = previousSnapshot.parent;
            reusedSnapshot = true;
          } else {
            parentSnapshotId = previous && previousSnapshot ? previous.headSnapshotId : null;
            snapshotId = saveSnapshot(
              store,
              {
                parent: parentSnapshotId,
                reason: formatSnapshotReason(reason, syncStatus),
                actor: threadId,
                runId,
                files: scanned.files,
              },
              { projectId, environmentId },
            );
            reusedSnapshot = false;
          }

          let baselineSnapshotId: string;
          let baselineCommit: string | null;
          let baselineBranch: string | null;
          let baselineDirty: boolean;
          let newBaseline: boolean;

          if (!previous || !previousSnapshot) {
            baselineSnapshotId = snapshotId;
            baselineCommit = git?.headCommit ?? null;
            baselineBranch = git?.branch ?? null;
            baselineDirty = git?.dirty ?? false;
            newBaseline = true;
          } else if (reason === "checkpoint") {
            baselineSnapshotId = previous.baselineSnapshotId;
            baselineCommit = previous.baselineCommit;
            baselineBranch = previous.baselineBranch;
            baselineDirty = previous.baselineDirty;
            newBaseline = false;
          } else {
            const continuingDirtyWork =
              repoKind === "git" &&
              Boolean(git?.dirty) &&
              previous.repoKind === "git" &&
              previous.root === canonicalRoot &&
              previous.baselineBranch === (git?.branch ?? null) &&
              previous.baselineCommit === (git?.headCommit ?? null);

            if (continuingDirtyWork) {
              baselineSnapshotId = previous.baselineSnapshotId;
              baselineCommit = previous.baselineCommit;
              baselineBranch = previous.baselineBranch;
              baselineDirty = previous.baselineDirty;
              newBaseline = false;
            } else {
              baselineSnapshotId = snapshotId;
              baselineCommit = git?.headCommit ?? null;
              baselineBranch = git?.branch ?? null;
              baselineDirty = git?.dirty ?? false;
              newBaseline =
                previous.baselineSnapshotId !== baselineSnapshotId ||
                previous.baselineCommit !== baselineCommit ||
                previous.baselineBranch !== baselineBranch ||
                previous.baselineDirty !== baselineDirty ||
                previous.root !== canonicalRoot ||
                previous.repoKind !== repoKind;
            }
          }

          const revision = (previous?.revision ?? 0) + 1;
          const checkpointCount = (previous?.checkpointCount ?? 0) + 1;
          const entry: LocalCheckpointHistoryEntry = {
            seq: checkpointCount,
            snapshotId,
            parentSnapshotId,
            baselineSnapshotId,
            reason,
            threadId,
            runId,
            at: now,
            reusedSnapshot,
            newBaseline,
            fileCount: scanned.files.length,
            repoKind,
            syncStatus,
            synced,
            headCommit: git?.headCommit ?? null,
            branch: git?.branch ?? null,
            dirty: git?.dirty ?? false,
            warnings,
          };

          const nextState: LocalCheckpointState = {
            version: 1,
            environmentId,
            projectId,
            root: canonicalRoot,
            repoKind,
            revision,
            checkpointCount,
            earliestSnapshotId:
              previous && previousSnapshot ? previous.earliestSnapshotId : snapshotId,
            baselineSnapshotId,
            baselineCommit,
            baselineBranch,
            baselineDirty,
            headSnapshotId: snapshotId,
            syncStatus,
            synced,
            git,
            warnings,
            updatedAt: now,
            history: appendHistoryEntry(previous?.history ?? [], entry),
          };

          store.set(key, nextState);

          return {
            snapshotId,
            parentSnapshotId,
            baselineSnapshotId,
            reusedSnapshot,
            newBaseline,
            revision,
            reason,
            root: canonicalRoot,
            repoKind,
            syncStatus,
            synced,
            base: toBaseInfo(nextState),
            git,
            fileCount: scanned.files.length,
            skippedUnsupportedCount: scanned.skippedUnsupportedCount,
            excludedTrackedSecretCount: scanned.excludedTrackedSecretCount,
            warnings,
            at: now,
          };
        });
      } catch (error) {
        lastError = error;
        if (!isTransientFileScanError(error) || attempt === MAX_SCAN_ATTEMPTS) {
          throw error;
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, attempt * 25));
      }
    }

    throw lastError;
  });
}

export function localCheckpointStatus(
  store: Store,
  environmentId: string,
  projectId: string,
): LocalCheckpointStatus | null {
  const state = store.get<LocalCheckpointState>(localCheckpointKey(environmentId, projectId));
  if (!state) return null;
  return {
    environmentId: state.environmentId,
    projectId: state.projectId,
    root: state.root,
    repoKind: state.repoKind,
    revision: state.revision,
    checkpointCount: state.checkpointCount,
    earliestSnapshotId: state.earliestSnapshotId,
    baselineSnapshotId: state.baselineSnapshotId,
    headSnapshotId: state.headSnapshotId,
    syncStatus: state.syncStatus,
    synced: state.synced,
    base: toBaseInfo(state),
    git: state.git,
    warnings: state.warnings,
    updatedAt: state.updatedAt,
    latest: state.history[state.history.length - 1] ?? null,
  };
}

export function localCheckpointHistory(
  store: Store,
  environmentId: string,
  projectId: string,
  limit?: number,
): LocalCheckpointHistoryEntry[] {
  const state = store.get<LocalCheckpointState>(localCheckpointKey(environmentId, projectId));
  if (!state) return [];
  if (limit === undefined) return state.history.slice();
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("Provide a positive integer history limit.");
  }
  return state.history.slice(-limit);
}

/** Return all distinct snapshot IDs retained by this project's local checkpoint lineage. */
export function listLocalCheckpointSnapshotIds(
  store: Store,
  environmentId: string,
  projectId: string,
): string[] {
  const state = store.get<LocalCheckpointState>(localCheckpointKey(environmentId, projectId));
  if (!state) return [];
  const ids = new Set<string>();
  const seeds = [
    state.headSnapshotId,
    state.baselineSnapshotId,
    state.earliestSnapshotId,
    ...state.history.map((item) => item.snapshotId),
  ];
  for (const seed of seeds) {
    let cursor: string | null = seed;
    while (cursor && !ids.has(cursor)) {
      ids.add(cursor);
      try {
        cursor = snapshotRecord(store, cursor).parent;
      } catch {
        break;
      }
    }
  }
  return [...ids];
}
