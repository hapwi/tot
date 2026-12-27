import { publishDownloads } from "./public-release.ts";
import { releaseFeedName, stableVersion } from "../src/desktop-support/release-version.ts";
import { execFileSync } from "node:child_process";
import { readFileSync, appendFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { publishedBuildArtifacts } from "./release-cleanup.ts";
const repo = "repos/hapwi/tot";
const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" });
type Draft = {
  id: number;
  draft: boolean;
  prerelease: boolean;
  tag_name: string;
  body?: string;
  published_at?: string | null;
  created_at: string;
  assets: { id: number; name: string; size: number; digest?: string | null }[];
};
function writeApi(method: string, path: string, value: object) {
  return JSON.parse(
    execFileSync("gh", ["api", "--method", method, `${repo}/${path}`, "--input", "-"], {
      input: JSON.stringify(value),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    }),
  );
}
function releaseTag(tag: string, sha: string) {
  const pages = JSON.parse(
    gh("api", "--paginate", "--slurp", `${repo}/git/matching-refs/tags/${tag}?check=${Date.now()}`),
  );
  let ref = pages.flat().find((value: { ref: string }) => value.ref === `refs/tags/${tag}`)?.object;
  const exists = !!ref;
  for (let i = 0; ref?.type === "tag" && i < 4; i++)
    ref = JSON.parse(gh("api", `${repo}/git/tags/${ref.sha}`)).object;
  if (exists && (ref?.type !== "commit" || ref.sha !== sha))
    throw new Error(
      `Tag ${tag} is immutable and belongs to another source. Retain its identity; do not move it.`,
    );
  return exists;
}
function taggedRelease(tag: string, required = true) {
  // GitHub's by-tag endpoint excludes drafts; list releases with write access instead.
  const releases = gh(
    "api",
    "--paginate",
    `${repo}/releases?per_page=100&check=${Date.now()}`,
    "--jq",
    ".[] | {id, tag_name} | @json",
  ).trim();
  const matches = (releases ? releases.split("\n").map((line) => JSON.parse(line)) : []).filter(
    (value: Pick<Draft, "id" | "tag_name">) => value.tag_name === tag,
  );
  if (matches.length > 1)
    throw new Error(`Multiple drafts exist for ${tag}; select the release ID explicitly.`);
  const release = matches[0];
  if (!release && required) throw new Error(`Release ${tag} was not found.`);
  return release
    ? (JSON.parse(gh("api", `${repo}/releases/${release.id}?check=${Date.now()}`)) as Draft)
    : null;
}
export function assertReleaseDraft(
  release: {
    draft: boolean;
    prerelease: boolean;
    tag_name: string;
    body?: string;
    published_at?: string | null;
  },
  tag: string,
  sha?: string,
) {
  if (
    !release.draft ||
    release.published_at ||
    !release.prerelease ||
    release.tag_name !== tag ||
    (sha && !release.body?.split(/\r?\n/).includes(`Source: ${sha}`))
  )
    throw new Error("Only the matching unpublished release draft may receive build files.");
}
function readDraft(id: number, tag: string, sha: string) {
  const release = JSON.parse(gh("api", `${repo}/releases/${id}?check=${Date.now()}`)) as Draft;
  assertReleaseDraft(release, tag, sha);
  return release;
}
export function uploadReleaseAssets(id: number, tag: string, sha: string, files: string[]) {
  for (const file of files) {
    const release = readDraft(id, tag, sha);
    const old = release.assets.find((asset) => asset.name === basename(file));
    if (old) gh("api", "--method", "DELETE", `${repo}/releases/assets/${old.id}`);
    readDraft(id, tag, sha);
    gh(
      "api",
      "--method",
      "POST",
      `https://uploads.github.com/${repo}/releases/${id}/assets?name=${encodeURIComponent(basename(file))}`,
      "-H",
      "Content-Type: application/octet-stream",
      "--input",
      file,
    );
  }
}
export function releaseAssetNames(version: string, target: string) {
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
    return [`${base}.zip`, `${base}.manifest.json`, `${base}.sha256`, `${base}.zip.blockmap`, `${base}.dmg`];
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
  if (!["prepare", "upload", "publish"].includes(action))
    throw new Error("Choose prepare, upload or publish.");
  releaseTag(tag, sha);
  if (action === "prepare") {
    execFileSync("git", ["merge-base", "--is-ancestor", sha, "origin/main"]);
    const notes = execFileSync(process.execPath, ["scripts/release-notes.ts"], {
      encoding: "utf8",
      env: { ...process.env, GITHUB_SHA: sha },
    });
    let release = taggedRelease(tag, false);
    if (release) assertReleaseDraft(release, tag);
    const attempts = new Set(
      release?.body?.split(/\r?\n/).filter((line) => /^Attempt: [a-f0-9]{40}( |$)/.test(line)),
    );
    const previous = release?.body?.match(/^Source: ([a-f0-9]{40})$/m)?.[1];
    if (release && !previous)
      throw new Error(
        "The unpublished draft lacks an exact source history; inspect it before retrying.",
      );
    if (previous && ![...attempts].some((line) => line.startsWith(`Attempt: ${previous}`)))
      attempts.add(`Attempt: ${previous}`);
    const run = process.env.GITHUB_RUN_ID,
      attempt = process.env.GITHUB_RUN_ATTEMPT;
    attempts.add(
      `Attempt: ${sha}${run && attempt ? ` https://github.com/hapwi/tot/actions/runs/${run}/attempts/${attempt}` : process.env.TOT_LOCAL_RELEASE_COMMIT === sha ? " local" : ""}`,
    );
    const body = `${notes.trim()}\n\n${[...attempts].join("\n")}\n`;
    if (!release) {
      release = writeApi("POST", "releases", {
        tag_name: tag,
        target_commitish: sha,
        name: `Tot ${tag}`,
        body,
        draft: true,
        prerelease: true,
      });
    } else {
      release = writeApi("PATCH", `releases/${release.id}`, {
        tag_name: tag,
        target_commitish: sha,
        body,
      });
    }
    if (!release) throw new Error("Release draft was not prepared.");
    assertReleaseDraft(release, tag, sha);
    for (const asset of release.assets) {
      readDraft(release.id, tag, sha);
      gh("api", "--method", "DELETE", `${repo}/releases/assets/${asset.id}`);
    }
    uploadReleaseAssets(release.id, tag, sha, ["scripts/install.sh"]);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `release_id=${release.id}\n`);
    return;
  }
  const releaseId = process.env.TOT_RELEASE_ID;
  if (!releaseId || !/^[1-9]\d*$/.test(releaseId))
    throw new Error("An exact prepared release ID is required.");
  const release = readDraft(Number(releaseId), tag, sha);
  if (action === "upload" && target) {
    uploadReleaseAssets(
      release.id,
      tag,
      sha,
      releaseAssetNames(version, target).map((name) => join("out/install", target, name)),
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
  for (const platform of ["linux-x64", "darwin-arm64"]) {
    const asset = release.assets.find(
      (asset) => asset.name === `Tot-${version}-${platform}.manifest.json`,
    )!;
    const m = JSON.parse(
      gh("api", `${repo}/releases/assets/${asset.id}`, "-H", "Accept: application/octet-stream"),
    );
    if (
      m.version !== version ||
      m.sourceCommit !== sha ||
      m.sourceTag !== tag ||
      m.platform !== platform.split("-")[0] ||
      m.archive !== `Tot-${version}-${platform}.zip` ||
      (stableVersion(version) && (m.hostProgram !== "blood-v1" || m.serviceMode !== "supervised-native" ||
        (platform === "linux-x64" ? m.appImage !== `Tot-${version}-linux-x64.AppImage` :
          m.dmg !== `Tot-${version}-darwin-arm64.dmg` || !/^[a-f0-9]{64}$/.test(m.dmgSha256) ||
          m.blockmap !== m.archive + ".blockmap" || !m.signing.startsWith('Developer ID Application: ') ||
          m.notarization !== "Notarized and stapled")))
    )
      throw new Error("Uploaded manifest source differs from this release.");
    for (const [file, digest] of [
      [m.archive, m.sha256],
      [m.appImage, m.appImageSha256],
      [m.blockmap, m.blockmapSha256],
      [m.dmg, m.dmgSha256],
    ])
      if (
        file &&
        !release.assets.some(
          (a: { name: string; digest?: string | null }) =>
            a.name === file && a.digest === `sha256:${digest}`,
        )
      )
        throw new Error("Uploaded asset digest does not match its manifest.");
  }
  readDraft(release.id, tag, sha);
  if (!releaseTag(tag, sha)) writeApi("POST", "git/refs", { ref: `refs/tags/${tag}`, sha });
  if (stableVersion(version)) {
    const names = ["linux-x64", "darwin-arm64"].flatMap(platform => releaseAssetNames(version, platform));
    const assets = names.map(name => release.assets.find(asset => asset.name === name)!);
    const localFiles = new Map<string, string>();
    if (!process.env.GITHUB_ACTIONS) {
      for (const platform of ["linux-x64", "darwin-arm64"])
        for (const name of releaseAssetNames(version, platform))
          localFiles.set(name, join("out/install", platform, name));
    }
    publishDownloads(tag, sha, release.body!, assets, localFiles);
  }
  readDraft(release.id, tag, sha);
  gh(
    "api",
    "--method",
    "PATCH",
    `${repo}/releases/${releaseId}`,
    "-F",
    "draft=false",
    "-F",
    "prerelease=false",
    "-f",
    "make_latest=true",
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  releaseDraft(process.argv[2], process.argv[3], process.argv[4], process.argv[5]);
