import { execFileSync } from "node:child_process";

export const SNAPSHOT_WORKFLOW = ".github/workflows/latest-snapshots.yml";
export const SNAPSHOT_REPOSITORY = "hapwi/tot";

export function isSnapshotEvent(event: string | undefined) {
  return event === "schedule" || event === "workflow_dispatch";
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
