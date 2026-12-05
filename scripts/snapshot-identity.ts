import { execFileSync } from "node:child_process";

export function snapshotIdentity(
  root: string,
  sourceCommit: string,
  environment: NodeJS.ProcessEnv,
  git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim(),
) {
  const run = environment.GITHUB_RUN_ID;
  const attempt = environment.GITHUB_RUN_ATTEMPT;
  if (
    environment.GITHUB_REPOSITORY !== "hapwi/tot" ||
    environment.GITHUB_REF !== "refs/heads/main" ||
    environment.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    environment.GITHUB_SHA !== sourceCommit ||
    !/^[a-f0-9]{40}$/.test(sourceCommit) ||
    !/^[1-9]\d*$/.test(run ?? "") ||
    !/^[1-9]\d*$/.test(attempt ?? "") ||
    git("status", "--porcelain", "--untracked-files=normal")
  )
    throw new Error(
      "Latest packaging requires a clean, full, manually dispatched hapwi/tot main checkout.",
    );
  const sequence = mainSequence(sourceCommit, git);
  if (!sequence) throw new Error("Could not determine Latest snapshot order on main.");
  return {
    channel: "snapshot" as const,
    sourceRepository: "hapwi/tot",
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
