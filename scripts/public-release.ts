import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distributionRepository } from "../src/desktop-support/release-version.ts";

type Asset = { id: number; name: string; size: number; digest?: string | null };
type Release = {
  id: number; tag_name: string; body?: string; target_commitish: string;
  draft: boolean; prerelease: boolean; published_at?: string | null; assets: Asset[];
};
const repo = `repos/${distributionRepository}`;
const digest = (path: string) => "sha256:" + createHash("sha256").update(readFileSync(path)).digest("hex");

// The source repository's token never needs write access to the public repository.
function api(path: string, method = "GET", payload?: object, asset?: string) {
  const token = process.env.TOT_RELEASES_TOKEN;
  if (process.env.GITHUB_ACTIONS === "true" && !token)
    throw new Error("Configure TOT_RELEASES_TOKEN for the public downloads repository.");
  const endpoint = (asset ? "https://uploads.github.com/" : "") + repo + path;
  const flags = asset ? ["-H", "Content-Type: application/octet-stream", "--input", asset]
    : payload ? ["--input", "-"] : [];
  const result = execFileSync("gh", ["api", "--method", method, endpoint, ...flags], {
    encoding: "utf8", input: payload ? JSON.stringify(payload) : undefined,
    env: token ? { ...process.env, GH_TOKEN: token } : process.env,
  });
  return result.trim() ? JSON.parse(result) : null;
}

export function verifyPublicAssets(actual: Asset[], expected: Asset[]) {
  if (actual.length !== expected.length || expected.some(item => !actual.some(a =>
    a.name === item.name && a.size === item.size && a.digest === item.digest &&
    /^sha256:[a-f0-9]{64}$/.test(a.digest ?? ""))))
    throw new Error("Public download files differ from the verified private packages.");
}

// Called only by the final stable publication command. Never push the private Git
// tree or its tag to the public repo. Both tags have the same version, different commits.
export function publishDownloads(tag: string, sha: string, body: string, assets: Asset[], localFiles?: ReadonlyMap<string, string>) {
  const info = api("");
  if (info.full_name !== distributionRepository || info.private !== false || !info.permissions?.push)
    throw new Error("Public Tot downloads require write access to the public releases repository.");
  const head = api("/git/ref/heads/main").object.sha;
  if (!/^[a-f0-9]{40}$/.test(head) || head === sha) throw new Error("Invalid public release target.");
  const refs = () => api("/git/matching-refs/tags/" + tag)
    .find((r: { ref: string }) => r.ref === "refs/tags/" + tag)?.object.sha;
  const matches: Release[] = api("/releases?per_page=100").filter((r: Release) => r.tag_name === tag);
  if (matches.length > 1) throw new Error("Resolve duplicate public release drafts before publishing.");
  let release = matches[0];
  const notes = body.split(/^Attempt:/m)[0].replace(/^For a verified manual installation,.*$/m, "").trim();
  const confirm = (r: Release) => {
    if (r.tag_name !== tag || r.body?.trim() !== notes || !r.body?.split(/\r?\n/).includes("Source: " + sha))
      throw new Error("Public release belongs to a different build. No assets were replaced.");
  };
  if (release) confirm(release);
  const existing = refs();
  if (existing && (!release || existing !== release.target_commitish))
    throw new Error("The public tag already exists at a different commit.");
  if (!release) release = api("/releases", "POST", {
    tag_name: tag, target_commitish: head, name: "Tot " + tag, body: notes, draft: true, prerelease: false,
  }) as Release;
  const path = "/releases/" + release.id;
  if (release.draft) {
    if (release.target_commitish !== head && !existing)
      throw new Error("Public repository changed since draft creation. Inspect the draft before retrying.");
    const temp = mkdtempSync(join(tmpdir(), "tot-public-"));
    try {
      for (const asset of assets) {
        if (release.assets.some(item => item.name === asset.name)) continue;
        const file = join(temp, asset.name);
        const local = localFiles?.get(asset.name);
        if (local && existsSync(local)) {
          // Verify a private snapshot of the bytes we will upload, even if
          // another build replaces the source file during publication.
          copyFileSync(local, file, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        } else {
          const fd = openSync(file, "wx", 0o600);
          try {
            execFileSync("gh", ["api", "repos/hapwi/tot/releases/assets/" + asset.id,
              "-H", "Accept: application/octet-stream"], { stdio: ["ignore", fd, "inherit"] });
          } finally { closeSync(fd); }
        }
        if (statSync(file).size !== asset.size || digest(file) !== asset.digest)
          throw new Error("Download failed release digest validation: " + asset.name);
        api(path + "/assets?name=" + encodeURIComponent(asset.name), "POST", undefined, file);
        rmSync(file);
      }
    } finally { rmSync(temp, { recursive: true, force: true }); }
    const ready: Release = api(path);
    confirm(ready);
    verifyPublicAssets(ready.assets, assets);
    if (!ready.draft || ready.target_commitish !== release.target_commitish)
      throw new Error("Public draft changed during upload.");
    if (!existing) api("/git/refs", "POST", { ref: "refs/tags/" + tag, sha: head });
    if (refs() !== ready.target_commitish) throw new Error("Public release tag verification failed.");
    api(path, "PATCH", { tag_name: tag, draft: false, prerelease: false, make_latest: "true" });
  }
  const published: Release = api(path);
  confirm(published);
  verifyPublicAssets(published.assets, assets);
  if (published.draft || published.prerelease || !published.published_at || refs() !== published.target_commitish)
    throw new Error("Public download publication could not be confirmed.");
  console.log(`Verified https://github.com/${distributionRepository}/releases/tag/${tag}`);
}
