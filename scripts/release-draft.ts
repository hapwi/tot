import { execFileSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedBuildArtifacts } from "./release-cleanup.ts";
const repo = "repos/hapwi/tot";
const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
function taggedRelease(tag: string) {
  // GitHub's by-tag endpoint excludes drafts; list releases with write access instead.
  const pages = JSON.parse(gh("api", "--paginate", "--slurp", `${repo}/releases?per_page=100`));
  const release = pages.flat().find((value: { tag_name: string }) => value.tag_name === tag);
  if (!release) throw new Error(`Release ${tag} was not found.`);
  return release;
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
    throw new Error("Only the matching unpublished alpha draft may receive build files.");
}
function names(version: string, target: string) {
  const base = `Tot-${version}-${target}`;
  if (target === "linux-x64")
    return [
      `${base}.zip`,
      `${base}.manifest.json`,
      `${base}.sha256`,
      `${base}.AppImage`,
      "alpha-linux.yml",
    ];
  if (target === "darwin-arm64")
    return [`${base}.zip`, `${base}.manifest.json`, `${base}.sha256`, `${base}.zip.blockmap`];
  throw new Error("Unsupported release platform.");
}
export function releaseDraft(action: string, tag: string, sha: string, target?: string) {
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  if (
    tag !== `v${version}` ||
    !/^v\d+\.\d+\.\d+-alpha\.[1-9]\d*$/.test(tag) ||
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
    try {
      execFileSync("gh", ["api", "--method", "POST", `${repo}/releases`, "--input", "-"], {
        input: JSON.stringify({
          tag_name: tag,
          target_commitish: sha,
          name: `Tot ${tag}`,
          body,
          draft: true,
          prerelease: true,
        }),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      assertReleaseDraft(taggedRelease(tag), tag, sha);
    }
    assertReleaseDraft(taggedRelease(tag), tag, sha);
    gh("release", "upload", tag, "scripts/install.sh", "--clobber", "--repo", "hapwi/tot");
    return;
  }
  const release = taggedRelease(tag);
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
    gh("release", "edit", tag, "--draft=false", "--prerelease", "--repo", "hapwi/tot");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  releaseDraft(process.argv[2], process.argv[3], process.argv[4], process.argv[5]);
