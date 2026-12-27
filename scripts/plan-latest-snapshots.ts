import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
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
const latestRepo = "repos/hapwi/tot-releases";
export const githubLatestBase = "https://raw.githubusercontent.com/hapwi/tot-releases/latest-feed/";
const latestReleaseGap = 6 * 3600;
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
  return platforms.filter(({ target }) => !successfulSnapshotRun(sha, target, read, runs));
}

function successfulSnapshotRun(sha: string, target: string, read: ReadGitHub, runs = new Map<number, Run>()) {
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
        return runId;
    }
    return undefined;
}

type PublicPlan = {
  retryAfter?: number;
  include: typeof platforms;
  promote: { target: string; mode: "build" | "reuse" | "renew"; artifactId?: number; runId?: number }[];
};

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function planPublicLatest(
  sha: string,
  sequence: number,
  publicKey: string,
  read: ReadGitHub,
  pointer: (target: string) => unknown,
  now = Math.floor(Date.now() / 1000),
  scheduled = false,
): PublicPlan {
  if (!/^[a-f0-9]{40}$/.test(sha) || !positiveInteger(sequence))
    throw new Error("Expected the exact main commit and sequence.");
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  const plan: PublicPlan = { include: [], promote: [] };
  const published = new Map<string, {
    sourceCommit: string; sequence: number; expiresAt: number;
  }>();
  for (const { target } of platforms) {
    const raw = pointer(target);
    if (raw !== undefined) {
      const envelope = raw as { payload?: string; signature?: string } | null;
      if (!envelope || typeof envelope.payload !== "string" || typeof envelope.signature !== "string")
        throw new Error(`Malformed Latest pointer for ${target}.`);
      const bytes = Buffer.from(envelope.payload, "base64");
      if (!verify(null, bytes, key, Buffer.from(envelope.signature, "base64")))
        throw new Error(`Invalid Latest signature for ${target}.`);
      const signed = JSON.parse(bytes.toString("utf8"));
      if (signed.schemaVersion !== 1 || signed.channel !== "snapshot" ||
          signed.target !== target || signed.sourceRepository !== SNAPSHOT_REPOSITORY ||
          signed.sourceBranch !== "main" || !positiveInteger(signed.sequence) ||
          !positiveInteger(signed.issuedAt) || !positiveInteger(signed.expiresAt) ||
          signed.expiresAt <= signed.issuedAt || signed.expiresAt - signed.issuedAt > 7 * 86400 ||
          signed.issuedAt > now + 300 || !/^[a-f0-9]{40}$/.test(signed.sourceCommit))
        throw new Error(`Invalid signed Latest pointer for ${target}.`);
      if (signed.sequence > sequence || (signed.sequence === sequence && signed.sourceCommit !== sha) ||
          (signed.sourceCommit === sha && signed.sequence !== sequence))
        throw new Error(`The published Latest pointer conflicts with the exact main commit for ${target}.`);
      published.set(target, signed);
    }
  }

  if (scheduled && published.size > 0 &&
      ![...published.values()].some(({ sourceCommit }) => sourceCommit === sha)) {
    const retryAfter = Math.max(...[...published].map(([target, pointer]) => {
      const tag = `snapshot-${pointer.sequence}-${pointer.sourceCommit}-${target}`;
      const release = read(`${latestRepo}/releases/tags/${tag}`) as {
        tag_name?: string; draft?: boolean; prerelease?: boolean; immutable?: boolean; published_at?: string;
      } | null;
      const publishedAt = Date.parse(release?.published_at ?? "") / 1000;
      if (release?.tag_name !== tag || release.draft !== false || release.prerelease !== true ||
          release.immutable !== true || !positiveInteger(publishedAt) || publishedAt > now + 300)
        throw new Error(`Could not verify the Latest release time for ${target}.`);
      return publishedAt + latestReleaseGap;
    }));
    if (now < retryAfter) return { ...plan, retryAfter };
  }

  for (const platform of platforms) {
    const { target } = platform;
    const previous = published.get(target);
    if (previous?.sourceCommit === sha) {
      if (previous.expiresAt <= now + 2 * 86400) plan.promote.push({ target, mode: "renew" });
      continue;
    }

    const runId = successfulSnapshotRun(sha, target, read);
    if (runId !== undefined) {
      const pages = read(`${repo}/actions/runs/${runId}/artifacts?per_page=100`, true) as {
        artifacts: { id: number; name: string; expired: boolean }[];
      }[];
      const prefix = `latest-${sha}-${target}-`;
      const found = pages.flatMap(({ artifacts }) => artifacts)
        .filter(a => a.expired === false && positiveInteger(a.id) &&
          a.name.startsWith(prefix) && /^[1-9]\d*$/.test(a.name.slice(prefix.length)))
        .sort((a, b) => Number(b.name.slice(prefix.length)) - Number(a.name.slice(prefix.length)))[0];
      if (found) {
        plan.promote.push({ target, mode: "reuse", artifactId: found.id, runId });
        continue;
      }
    }
    plan.include.push(platform);
    plan.promote.push({ target, mode: "build" });
  }
  return plan;
}

async function readPublicPointer(target: string) {
  const response = await fetch(new URL(`latest-${target}.json`, githubLatestBase), {
    redirect: "error",
    headers: { "cache-control": "no-cache" },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Could not read the public Latest pointer for ${target}.`);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response.body!) {
    length += chunk.byteLength;
    if (length > 65536) throw new Error("Latest pointer is too large.");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const stableManifestLimit = 128 * 1024;

export async function publishedStableSource(
  releaseValue: unknown,
  getManifest: (url: string) => Promise<Buffer>,
): Promise<string | undefined> {
  const release = releaseValue as {
    tag_name?: string; draft?: boolean; prerelease?: boolean; published_at?: string;
    assets?: { name: string; size: number; digest: string; browser_download_url: string }[];
  } | null;
  if (!release || release.draft !== false || release.prerelease !== false ||
      !release.published_at || typeof release.tag_name !== "string" ||
      !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(release.tag_name) || !Array.isArray(release.assets))
    return undefined;
  const version = release.tag_name.slice(1);
  const commits = await Promise.all(platforms.map(async ({ target }) => {
    const [platform, arch] = target.split("-");
    const name = `Tot-${version}-${target}.manifest.json`;
    const [asset, duplicate] = release.assets!.filter((entry) => entry?.name === name);
    const url = `https://github.com/hapwi/tot-releases/releases/download/${release.tag_name}/${name}`;
    if (duplicate || !asset || asset.browser_download_url !== url ||
        !positiveInteger(asset.size) || asset.size > stableManifestLimit ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest ?? "")) return undefined;
    const bytes = await getManifest(url);
    if (bytes.length !== asset.size || `sha256:${createHash("sha256").update(bytes).digest("hex")}` !== asset.digest)
      return undefined;
    const manifest = JSON.parse(bytes.toString("utf8"));
    if (manifest?.schemaVersion !== 1 || manifest.version !== version ||
        manifest.channel !== "release" || manifest.sourceRepository !== SNAPSHOT_REPOSITORY ||
        manifest.platform !== platform || manifest.arch !== arch ||
        typeof manifest.sourceCommit !== "string" || !/^[a-f0-9]{40}$/.test(manifest.sourceCommit))
      return undefined;
    return manifest.sourceCommit as string;
  }));
  return commits[0] && commits.every(commit => commit === commits[0]) ? commits[0] : undefined;
}

export function sameStableTree(main: string, stable: string | undefined, git: (...args: string[]) => string) {
  if (!stable || !/^[a-f0-9]{40}$/.test(stable) || !/^[a-f0-9]{40}$/.test(main)) return false;
  if (main === stable) return true;
  try {
    const mainTree = git("rev-parse", "--verify", `${main}^{tree}`);
    return /^[a-f0-9]{40}$/.test(mainTree) &&
      mainTree === git("rev-parse", "--verify", `${stable}^{tree}`);
  } catch {
    return false;
  }
}

export async function readStableManifest(url: string) {
  const signal = AbortSignal.timeout(12000);
  let response = await fetch(url, { redirect: "manual", signal });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = new URL(response.headers.get("location") ?? "");
    if (location.protocol !== "https:" || location.port || location.username || location.password ||
        location.hash || !["release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(location.hostname))
      throw new Error("Unexpected Stable manifest destination.");
    await response.body?.cancel();
    response = await fetch(location, { redirect: "error", signal });
  }
  if (!response.ok || !response.body) throw new Error("Stable manifest is unavailable.");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > stableManifestLimit) throw new Error("Stable manifest exceeds its size limit.");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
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

// Each publish job depends only on its own platform. Keep single-entry
// matrices so the shared steps and check names also work for artifact reuse.
function emitJobs(kind: "build" | "publish", jobs: PublicPlan["include"] | PublicPlan["promote"]) {
  for (const job of jobs) {
    const platform = job.target === "linux-x64" ? "linux" : "mac";
    appendFileSync(process.env.GITHUB_OUTPUT!, `${platform}_${kind}=${JSON.stringify({ include: [job] })}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const sha = git("rev-parse", "HEAD");
  const identity = snapshotIdentity(".", sha, process.env, git);
  const note = (message: string) => appendFileSync(process.env.GITHUB_STEP_SUMMARY!, `${message}\n`);
  if (sha !== git("rev-parse", "origin/main")) {
    note("Main advanced before this run planned its builds. The next tick checks the new tip.");
  } else if (!process.env.TOT_SNAPSHOT_BASE_URL || !process.env.TOT_SNAPSHOT_PUBLIC_KEY) {
    note("Latest builds are not configured. Set TOT_SNAPSHOT_BASE_URL and TOT_SNAPSHOT_PUBLIC_KEY first.");
  } else {
    assertSnapshotConfig(process.env);
    if (process.env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
        process.env.TOT_LATEST_VERIFY_ONLY === "true") {
      emitJobs("build", platforms);
      note("Verifying signed packages only. This run does not upload artifacts or publish.");
      process.exit(0);
    }
    let stableSource: string | undefined;
    try {
      stableSource = await publishedStableSource(readGitHub(`${latestRepo}/releases/latest`), readStableManifest);
    } catch {
      note("Could not prove the published Stable source; continuing normal Latest checks.");
    }
    if (sameStableTree(sha, stableSource, git)) {
      note(`Stable already ships the exact source tree on main (${stableSource}). No Latest build or promotion is needed.`);
      process.exit(0);
    }
    const repository = readGitHub(repo) as { private: boolean; default_branch: string };
    if (repository.default_branch !== "main") throw new Error("Expected Tot main as the default branch.");
    let include: typeof platforms;
    let promote: PublicPlan["promote"] = [];
    if (repository.private === true) {
      include = planLatestSnapshots(sha, readGitHub);
    } else {
      if (process.env.TOT_GITHUB_LATEST_ENABLED !== "true") {
        note("Public Latest delivery is not enabled. No public assets or build artifacts were staged.");
        process.exit(0);
      }
      if (process.env.TOT_SNAPSHOT_BASE_URL !== githubLatestBase)
        throw new Error("Public Latest requires the pinned tot-releases feed branch URL.");
      const feed = readGitHub(`${latestRepo}/branches/latest-feed`) as { protected: boolean };
      if (!feed.protected) throw new Error("Protect the tot-releases latest-feed branch first.");
      const pointers = new Map(await Promise.all(platforms.map(async ({ target }) =>
        [target, await readPublicPointer(target)] as const)));
      const plan = planPublicLatest(
        sha, identity.sequence, process.env.TOT_SNAPSHOT_PUBLIC_KEY!, readGitHub,
        (target) => pointers.get(target), Math.floor(Date.now() / 1000),
        process.env.GITHUB_EVENT_NAME === "schedule",
      );
      if (plan.retryAfter !== undefined) {
        note(`Skipping the automatic Latest build until ${new Date(plan.retryAfter * 1000).toISOString()}: six hours must pass after the last published Latest snapshot.`);
        process.exit(0);
      }
      ({ include, promote } = plan);
    }
    emitJobs("build", include);
    emitJobs("publish", promote);
    if (include.length || promote.length)
      note(`Latest on ${sha}: ${include.length} platform builds, ${promote.length} planned publications or renewals.`);
    else
      note(`No Latest builds or publications are needed for ${sha}.`);
  }
}
