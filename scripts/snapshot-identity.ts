import { execFileSync } from "node:child_process";

export const SNAPSHOT_WORKFLOW = ".github/workflows/latest-snapshots.yml";
export const SNAPSHOT_REPOSITORY = "hapwi/tot";

export function isSnapshotEvent(event: string | undefined) {
  return event === "schedule" || event === "workflow_dispatch";
}

const stableVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export type SnapshotPreview = { nextStable: string; builtAt: number };

/** Optional presentation metadata for one package; never its version or update order. */
export function snapshotPreview(
  packageVersion: string, nextStable: unknown, builtAt = Math.floor(Date.now() / 1000),
): SnapshotPreview | undefined {
  if (nextStable === undefined) return;
  if (typeof nextStable !== "string" || !stableVersion.test(nextStable) ||
      !stableVersion.test(packageVersion) || nextStable.length > 62 || packageVersion.length > 62)
    throw new Error("Set totRelease.nextStable to an explicit stable version.");
  const target = nextStable.split(".").map(BigInt);
  const base = packageVersion.split(".").map(BigInt);
  const firstChange = target.findIndex((value, index) => value !== base[index]);
  // A target which has already become the package version no longer adds a separate label.
  if (firstChange < 0 || target[firstChange]! < base[firstChange]!) return;
  if ([...target, ...base].some((component) => component > 18_446_744_073_709_551_615n) ||
      !Number.isSafeInteger(builtAt) || builtAt <= 0 || builtAt > 253_402_300_799)
    throw new Error("Latest preview metadata exceeds the app's bounds.");
  return { nextStable, builtAt };
}

export function sameSnapshotPreview(actual: unknown, expected: SnapshotPreview | undefined) {
  if (!expected) return actual === undefined;
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
  const record = actual as Record<string, unknown>;
  return Object.keys(record).length === 2 &&
    record.nextStable === expected.nextStable && record.builtAt === expected.builtAt;
}

export function assertSnapshotConfig(environment: NodeJS.ProcessEnv) {
  const feed = URL.parse(environment.TOT_SNAPSHOT_BASE_URL ?? "");
  if (!feed || feed.protocol !== "https:" || feed.username || feed.password || feed.search ||
      feed.hash || !feed.pathname.endsWith("/") ||
      !/^[A-Za-z0-9_-]{43}$/.test(environment.TOT_SNAPSHOT_PUBLIC_KEY ?? ""))
    throw new Error("Latest packaging needs a pinned Ed25519 key and an HTTPS feed base ending in /.");
}

export function snapshotIdentity(
  root: string,
  sourceCommit: string,
  environment: NodeJS.ProcessEnv,
  git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
) {
  const run = environment.GITHUB_RUN_ID;
  const attempt = environment.GITHUB_RUN_ATTEMPT;
  if (
    environment.GITHUB_ACTIONS !== "true" ||
    environment.GITHUB_REPOSITORY !== SNAPSHOT_REPOSITORY ||
    environment.GITHUB_REF !== "refs/heads/main" ||
    environment.GITHUB_WORKFLOW_REF !== `${SNAPSHOT_REPOSITORY}/${SNAPSHOT_WORKFLOW}@refs/heads/main` ||
    !isSnapshotEvent(environment.GITHUB_EVENT_NAME) ||
    environment.GITHUB_SHA !== sourceCommit ||
    !/^[a-f0-9]{40}$/.test(sourceCommit) ||
    !/^[1-9]\d*$/.test(run ?? "") ||
    !/^[1-9]\d*$/.test(attempt ?? "") ||
    git("status", "--porcelain", "--untracked-files=normal")
  )
    throw new Error(
      "Latest packaging requires a clean, exact main checkout in the Tot Latest snapshots workflow.",
    );
  const sequence = mainSequence(sourceCommit, git);
  if (!sequence) throw new Error("Could not determine Latest snapshot order on main.");
  return {
    channel: "snapshot" as const,
    sourceRepository: SNAPSHOT_REPOSITORY,
    sourceBranch: "main",
    sourceCommit,
    sequence,
    workflowRunId: run,
    workflowRunAttempt: attempt,
  };
}

export function mainSequence(sourceCommit: string, git: (...args: string[]) => string) {
  if (git("rev-parse", "--is-shallow-repository") !== "false") return undefined;
  if (!git("rev-list", "--first-parent", "origin/main").split("\n").includes(sourceCommit))
    return undefined;
  const value = Number(git("rev-list", "--first-parent", "--count", sourceCommit));
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
