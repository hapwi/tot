import {
  cleanupBuildCopies,
  cleanupPublishedInstallers,
  installedRelease,
  withBuildLock,
  type Publication,
} from "./build-cleanup.ts";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  releaseAssetNames,
  releaseDraft,
  uploadReleaseAssets,
  assertReleaseDraft,
} from "./release-draft.ts";

type Proof = {
  format: 1;
  version: string;
  sourceCommit: string;
  target: string;
  checkedAt: string;
  checks: string[];
  assets: { name: string; sha256: string }[];
};
const platforms = ["linux-x64", "darwin-arm64"];
export function assertSourceBundleHead(heads: string, sha: string) {
  if (!heads.split(/\r?\n/).some((line) => line === `${sha} refs/heads/main`))
    throw new Error("The offline source bundle must contain main at the exact release commit.");
}
export const localProofName = (version: string, target: string) =>
  `Tot-${version}-${target}.local-build.json`;
export function validateLocalProof(
  proof: Proof,
  version: string,
  sha: string,
  target: string,
  digest: (name: string) => string | undefined,
) {
  const expected = releaseAssetNames(version, target);
  if (
    proof.format !== 1 ||
    proof.version !== version ||
    proof.sourceCommit !== sha ||
    proof.target !== target ||
    !Number.isFinite(Date.parse(proof.checkedAt)) ||
    !Array.isArray(proof.checks) ||
    !["assets", "isolated-startup", ...(target === "linux-x64" ? ["focused-harness"] : [])].every(
      (check) => proof.checks.includes(check),
    ) ||
    !Array.isArray(proof.assets) ||
    proof.assets.length !== expected.length ||
    new Set(proof.assets.map((asset) => asset.name)).size !== expected.length ||
    !expected.every((name) =>
      proof.assets.some(
        (asset) =>
          asset.name === name &&
          /^[a-f0-9]{64}$/.test(asset.sha256) &&
          asset.sha256 === digest(name),
      ),
    )
  )
    throw new Error(
      `Missing or mismatched local build evidence for ${target}. Rebuild and verify this exact source.`,
    );
}
const hash = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

export async function buildLocalPackages(
  target: string,
  run: (script: string, ...args: string[]) => Promise<void>,
) {
  const packageTarget = async () => {
    await run("scripts/desktop-build.ts", target);
    if (target === "linux-x64") await run("scripts/release-build.ts");
  };
  if (target !== "linux-x64") return packageTarget();

  // Keep the release lock until both lanes exit, even if one fails first.
  const results = await Promise.allSettled([run("scripts/check-local.ts"), packageTarget()]);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length === 1) throw failures[0];
  if (failures.length)
    throw new AggregateError(failures, "The Linux release build and harness failed.");
}

export async function localRelease(
  action: string,
  version: string,
  sha: string,
  releaseId?: string,
  uploadTarget?: string,
) {
  if (process.env.GITHUB_ACTIONS === "true")
    throw new Error("Local releases must run outside GitHub Actions.");
  const root = resolve(import.meta.dirname, "..");
  process.chdir(root);
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const tag = `v${version}`;
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    JSON.parse(readFileSync("package.json", "utf8")).version !== version ||
    git("rev-parse", "HEAD") !== sha ||
    git("status", "--porcelain", "--untracked-files=normal") ||
    !/^(https:\/\/github\.com\/|git@github\.com:)hapwi\/tot(?:\.git)?$/.test(
      git("remote", "get-url", "origin"),
    )
  )
    throw new Error(
      "Use the clean exact release commit from hapwi/tot with its matching package version.",
    );
  if (!["prepare", "build", "upload", "publish", "cleanup"].includes(action))
    throw new Error("Choose prepare, build, upload, publish or cleanup.");
  const cleanup = async (publication: Publication) => {
    const installed = installedRelease(root, publication.version, publication.sourceCommit);
    for (const target of platforms) {
      const removed = await withBuildLock(root, target, () =>
        cleanupPublishedInstallers(root, publication, target, installed),
      );
      console.log(
        `Cleanup ${target}: ${removed.length} published installer files removed${installed ? "" : "; awaiting matching independent installation"}.`,
      );
    }
  };
  const tryCleanup = async (publication: Publication) => {
    try {
      await cleanup(publication);
    } catch (error) {
      console.warn(
        `Local build outputs retained: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  if (action === "cleanup") {
    if (!releaseId)
      throw new Error("Supply the publication receipt exported by the publishing machine.");
    const publication: Publication = JSON.parse(readFileSync(resolve(releaseId), "utf8"));
    if (publication.version !== version || publication.sourceCommit !== sha)
      throw new Error("The publication receipt belongs to another release.");
    await withBuildLock(root, "release", () => cleanup(publication));
    return;
  }
  const bundle = action === "build" ? process.env.TOT_LOCAL_SOURCE_BUNDLE : undefined;
  if (bundle) {
    git("bundle", "verify", resolve(bundle));
    assertSourceBundleHead(git("bundle", "list-heads", resolve(bundle), "refs/heads/main"), sha);
  } else {
    git("fetch", "origin", "main");
    git("merge-base", "--is-ancestor", sha, "origin/main");
  }
  const environment = {
    ...process.env,
    CI: "1",
    TOT_LOCAL_RELEASE_TAG: tag,
    TOT_LOCAL_RELEASE_COMMIT: sha,
    TOT_BUILD_CHANNEL: "release",
  };
  const node = (script: string, ...args: string[]) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [script, ...args], { env: environment, stdio: "inherit" });
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`${script} failed (${signal ?? `exit ${code}`}).`));
      });
    });
  const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
  const draft = () => {
    if (!releaseId || !/^[1-9]\d*$/.test(releaseId))
      throw new Error("Supply the exact release draft ID.");
    const value = JSON.parse(gh("api", `repos/hapwi/tot/releases/${releaseId}`));
    assertReleaseDraft(value, tag, sha);
    return value as { id: number; assets: { id: number; name: string; digest?: string }[] };
  };
  const target = uploadTarget ?? `${process.platform}-${process.arch}`;
  if (action === "prepare") {
    execFileSync(process.execPath, ["scripts/release-draft.ts", "prepare", tag, sha], {
      env: environment,
      stdio: "inherit",
    });
    console.log(
      gh(
        "api",
        "--paginate",
        "repos/hapwi/tot/releases?per_page=100",
        "--jq",
        `.[] | select(.tag_name == "${tag}" and .draft) | .id`,
      ).trim(),
    );
  } else if (action === "build") {
    if (!platforms.includes(target) || target !== `${process.platform}-${process.arch}`)
      throw new Error("Build on native Linux x64 or Apple Silicon Mac.");
    await withBuildLock(root, "release", async () => {
      // A publication can precede installation. Revisit its retained outputs at the next build.
      const installs = join(root, "out/install");
      if (existsSync(installs))
        for (const name of readdirSync(installs)) {
          if (/^publication-v\d+\.\d+\.\d+\.json$/.test(name))
            await tryCleanup(JSON.parse(readFileSync(join(installs, name), "utf8")));
        }
      const proof = join("out/install", target, localProofName(version, target));
      if (existsSync(proof))
        throw new Error(
          "This build already has a receipt. Preserve it; use upload or a separate clean build checkout.",
        );
      const native = existsSync("out/tot-chat-artifact.json")
        ? JSON.parse(readFileSync("out/tot-chat-artifact.json", "utf8"))
        : null;
      if (
        !native ||
        native.sourceCommit !== sha ||
        native.sourceDirty !== false ||
        native.version !== version ||
        native.platform !== process.platform ||
        native.arch !== process.arch ||
        !existsSync(native.entry)
      )
        await node("scripts/tot-chat-build.ts");
      execFileSync("npm", ["run", "build"], { env: environment, stdio: "inherit" });
      await buildLocalPackages(target, node);
      await node("scripts/release-verify.ts", target);
      await node("scripts/release-smoke.ts", target, "--local");
      const directory = join("out/install", target);
      const receipt: Proof = {
        format: 1,
        version,
        sourceCommit: sha,
        target,
        checkedAt: new Date().toISOString(),
        checks: [
          "assets",
          "isolated-startup",
          ...(target === "linux-x64" ? ["focused-harness"] : []),
        ],
        assets: releaseAssetNames(version, target).map((name) => ({
          name,
          sha256: hash(join(directory, name)),
        })),
      };
      writeFileSync(proof, JSON.stringify(receipt, null, 2) + "\n");
      console.log(`Verified ${target}: ${proof}`);
      await withBuildLock(root, "backend", () =>
        withBuildLock(root, target, () => cleanupBuildCopies(root, version, sha, target)),
      );
      console.log("Removed verified build intermediates; installers, receipts and logs remain.");
    });
  } else if (action === "upload") {
    if (!platforms.includes(target)) throw new Error("Choose a supported build target.");
    const release = draft();
    const directory = join("out/install", target),
      proofName = localProofName(version, target);
    validateLocalProof(
      JSON.parse(readFileSync(join(directory, proofName), "utf8")),
      version,
      sha,
      target,
      (name) => hash(join(directory, name)),
    );
    uploadReleaseAssets(
      release.id,
      tag,
      sha,
      [...releaseAssetNames(version, target), proofName].map((name) => join(directory, name)),
    );
  } else {
    const release = draft();
    for (const platform of platforms) {
      const proofAsset = release.assets.find(
        (asset) => asset.name === localProofName(version, platform),
      );
      if (!proofAsset) throw new Error(`Missing verified local build receipt for ${platform}.`);
      const proof = JSON.parse(
        gh(
          "api",
          `repos/hapwi/tot/releases/assets/${proofAsset.id}`,
          "-H",
          "Accept: application/octet-stream",
        ),
      );
      validateLocalProof(proof, version, sha, platform, (name) =>
        release.assets.find((asset) => asset.name === name)?.digest?.replace(/^sha256:/, ""),
      );
    }
    process.env.TOT_RELEASE_ID = String(release.id);
    releaseDraft("publish", tag, sha);
    const published = JSON.parse(gh("api", `repos/hapwi/tot/releases/${release.id}`));
    if (
      published.draft ||
      published.tag_name !== tag ||
      !published.published_at ||
      !published.body?.split(/\r?\n/).includes(`Source: ${sha}`)
    )
      throw new Error("Publication was not confirmed; local packages were retained.");
    const publication: Publication = {
      repository: "hapwi/tot",
      version,
      sourceCommit: sha,
      publishedAt: published.published_at,
      assets: published.assets.map((asset: { name: string; digest?: string }) => ({
        name: asset.name,
        sha256: asset.digest?.replace(/^sha256:/, "") ?? "",
      })),
    };
    const receipt = join(root, "out/install", `publication-${tag}.json`);
    writeFileSync(receipt, JSON.stringify(publication, null, 2) + "\n");
    console.log(`Published-release cleanup receipt: ${receipt}`);
    await withBuildLock(root, "release", () => tryCleanup(publication));
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await localRelease(
    process.argv[2],
    process.argv[3],
    process.argv[4],
    process.argv[5],
    process.argv[6],
  );
