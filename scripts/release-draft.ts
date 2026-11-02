import { releaseFeedName } from "../desktop/release-version.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedBuildArtifacts } from "./release-cleanup.ts";
const repo = "repos/hapwi/tot";
const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
function taggedRelease(tag: string, required = true) {
  // GitHub's by-tag endpoint excludes drafts; list releases with write access instead.
  const pages = JSON.parse(gh("api", "--paginate", "--slurp", `${repo}/releases?per_page=100&check=${Date.now()}`));
  const matches = pages.flat().filter((value: { tag_name: string }) => value.tag_name === tag);
  if (matches.length > 1) throw new Error(`Multiple drafts exist for ${tag}; select the release ID explicitly.`);
  const release = matches[0];
  if (!release && required) throw new Error(`Release ${tag} was not found.`);
  return release ? JSON.parse(gh("api", `${repo}/releases/${release.id}?check=${Date.now()}`)) : null;
}
export function assertReleaseDraft(
  release: { draft: boolean; prerelease: boolean; tag_name: string; body?: string },
  tag: string,
  sha: string,
) {
  if (
    !release.draft ||
    !release.prerelease ||
    release.tag_name !== tag ||
    !release.body?.includes(`Source: ${sha}`)
  )
    throw new Error("Only the matching unpublished release draft may receive build files.");
}
function names(version: string, target: string) {
  const base = `Tot-${version}-${target}`;
  if (target === "linux-x64")
    return [
      `${base}.zip`,
      `${base}.manifest.json`,
      `${base}.sha256`,
      `${base}.AppImage`,
      releaseFeedName(version),
    ];
  if (target === "darwin-arm64")
    return [`${base}.zip`, `${base}.manifest.json`, `${base}.sha256`, `${base}.zip.blockmap`];
  throw new Error("Unsupported release platform.");
}
export function releaseDraft(action: string, tag: string, sha: string, target?: string) {
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  if (
    tag !== `v${version}` ||
    !/^v\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(tag) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== sha
  )
    throw new Error("Release source and tag must match this checkout.");
  if (action === "prepare") {
    execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"]);
    const body = execFileSync(process.execPath, ["scripts/release-notes.ts"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_SHA: sha },
    });
    let release = taggedRelease(tag, false);
    if (!release) {
      release = JSON.parse(
        execFileSync("gh", ["api", "--method", "POST", `${repo}/releases`, "--input", "-"], {
          input: JSON.stringify({
            tag_name: tag,
            target_commitish: sha,
            name: `Tot ${tag}`,
            body,
            draft: true,
            prerelease: true,
          }),
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
        }),
      );
    }
    assertReleaseDraft(release, tag, sha);
    gh("release", "upload", tag, "scripts/install.sh", "--clobber", "--repo", "hapwi/tot");
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `release_id=${release.id}\n`);
    return;
  }
  const releaseId = process.env.TOT_RELEASE_ID;
  if (!releaseId || !/^[1-9]\d*$/.test(releaseId))
    throw new Error("An exact prepared release ID is required.");
  const release = JSON.parse(gh("api", `${repo}/releases/${releaseId}?check=${Date.now()}`));
  assertReleaseDraft(release, tag, sha);
  if (action === "upload" && target) {
    gh(
      "release",
      "upload",
      tag,
      ...names(version, target).map((name) => join("out/install", target, name)),
      "--clobber",
      "--repo",
      "hapwi/tot",
    );
    return;
  }
  if (action !== "publish") throw new Error("Choose prepare, upload or publish.");
  publishedBuildArtifacts(
    1,
    sha,
    tag,
    { ...release, draft: false, published_at: release.created_at },
    [],
  );
  const directory = mkdtempSync(join(tmpdir(), "tot-release-proof-"));
  try {
    gh(
      "release",
      "download",
      tag,
      "--repo",
      "hapwi/tot",
      "--pattern",
      "*.manifest.json",
      "--dir",
      directory,
    );
    for (const platform of ["linux-x64", "darwin-arm64"]) {
      const m = JSON.parse(
        readFileSync(join(directory, `Tot-${version}-${platform}.manifest.json`), "utf8"),
      );
      if (
        m.version !== version ||
        m.sourceCommit !== sha ||
        m.sourceTag !== tag ||
        m.platform !== platform.split("-")[0]
      )
        throw new Error("Uploaded manifest source differs from this release.");
      for (const [file, digest] of [
        [m.archive, m.sha256],
        [m.appImage, m.appImageSha256],
        [m.blockmap, m.blockmapSha256],
      ])
        if (
          file &&
          !release.assets.some(
            (a: { name: string; digest: string }) =>
              a.name === file && a.digest === `sha256:${digest}`,
          )
        )
          throw new Error("Uploaded asset digest does not match its manifest.");
    }
    gh("api", "--method", "PATCH", `${repo}/releases/${releaseId}`, "-F", "draft=false", "-F", "prerelease=false", "-f", "make_latest=true");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  releaseDraft(process.argv[2], process.argv[3], process.argv[4], process.argv[5]);
