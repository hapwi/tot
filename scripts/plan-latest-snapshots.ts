import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertSnapshotConfig,
  isSnapshotEvent,
  snapshotIdentity,
  SNAPSHOT_REPOSITORY,
  SNAPSHOT_WORKFLOW,
} from "./snapshot-identity.ts";

const platforms = [
  { target: "linux-x64", runner: "ubuntu-24.04" },
  { target: "darwin-arm64", runner: "macos-15" },
];
const repo = `repos/${SNAPSHOT_REPOSITORY}`;
const uploadStep = "Upload verified Latest snapshot";
type ReadGitHub = (path: string, paginate?: boolean) => unknown;
type Check = { conclusion: string; app: { slug: string } | null; details_url: string };
type Job = {
  run_id: number;
  name: string;
  head_sha: string;
  conclusion: string;
  steps: { name: string; conclusion: string }[];
};
type Run = {
  path: string;
  event: string;
  head_sha: string;
  head_branch: string;
  head_repository: { full_name: string };
};

export function planLatestSnapshots(sha: string, read: ReadGitHub) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Expected an exact main commit.");
  const runs = new Map<number, Run>();
  return platforms.filter(({ target }) => {
    const name = `Build Latest snapshot (${target})`;
    const query = new URLSearchParams({
      check_name: name,
      filter: "all",
      status: "completed",
      per_page: "100",
    });
    const pages = read(`${repo}/commits/${sha}/check-runs?${query}`, true) as { check_runs: Check[] }[];
    for (const check of pages.flatMap(({ check_runs }) => check_runs)) {
      if (check.conclusion !== "success" || check.app?.slug !== "github-actions") continue;
      const ids = /^https:\/\/github\.com\/hapwi\/tot\/actions\/runs\/(\d+)\/job\/(\d+)$/.exec(
        check.details_url,
      );
      if (!ids) continue;
      const runId = Number(ids[1]);
      let run = runs.get(runId);
      if (!run) {
        run = read(`${repo}/actions/runs/${runId}`) as Run;
        runs.set(runId, run);
      }
      if (run.path !== SNAPSHOT_WORKFLOW || !isSnapshotEvent(run.event) ||
          run.head_sha !== sha || run.head_branch !== "main" ||
          run.head_repository?.full_name !== SNAPSHOT_REPOSITORY) continue;
      const job = read(`${repo}/actions/jobs/${ids[2]}`) as Job;
      if (job.run_id === runId && job.head_sha === sha && job.name === name &&
          job.conclusion === "success" &&
          job.steps.some((step) => step.name === uploadStep && step.conclusion === "success"))
        return false;
    }
    return true;
  });
}

function readGitHub(path: string, paginate = false) {
  try {
    return JSON.parse(execFileSync("gh", ["api", path, ...(paginate ? ["--paginate", "--slurp"] : [])], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      maxBuffer: 16 * 1024 ** 2,
    }));
  } catch {
    throw new Error("Could not read GitHub snapshot history. No platform was queued. Try the next tick.");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const sha = git("rev-parse", "HEAD");
  snapshotIdentity(".", sha, process.env, git);
  const note = (message: string) => appendFileSync(process.env.GITHUB_STEP_SUMMARY!, `${message}\n`);
  if (sha !== git("rev-parse", "origin/main")) {
    note("Main advanced before this run planned its builds. The next tick checks the new tip.");
  } else if (!process.env.TOT_SNAPSHOT_BASE_URL || !process.env.TOT_SNAPSHOT_PUBLIC_KEY) {
    note("Latest builds are not configured. Set TOT_SNAPSHOT_BASE_URL and TOT_SNAPSHOT_PUBLIC_KEY first.");
  } else {
    assertSnapshotConfig(process.env);
    const repository = readGitHub(repo) as { private: boolean; default_branch: string };
    if (repository.private !== true || repository.default_branch !== "main")
      throw new Error("Latest snapshot artifacts may only be retained in the private Tot repository.");
    const include = planLatestSnapshots(sha, readGitHub);
    if (include.length) {
      appendFileSync(process.env.GITHUB_OUTPUT!, `matrix=${JSON.stringify({ include })}\n`);
      note(`Building Latest for ${include.map(({ target }) => target).join(", ")} at ${sha}.`);
    } else {
      note(`Both Latest platforms already built and uploaded a verified snapshot of ${sha}.`);
    }
  }
}
