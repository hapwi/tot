import { releaseFeedName } from "../src/desktop-support/release-version.ts";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

type Artifact = { id: number; name: string; workflow_run?: { id: number; head_sha: string } };
type Release = {
  draft: boolean;
  tag_name: string;
  published_at: string | null;
  assets: { name: string; size: number; digest?: string | null }[];
};
export function publishedBuildArtifacts(
  runId: number,
  sha: string,
  tag: string,
  release: Release,
  artifacts: Artifact[],
) {
  if (
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    !/^v\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?$/.test(tag)
  )
    throw new Error("Invalid release cleanup identity.");
  if (release.draft || !release.published_at || release.tag_name !== tag)
    throw new Error("The release is not published; build artifacts were retained.");
  const version = tag.slice(1);
  const expected = [
    releaseFeedName(version),
    "install.sh",
    ...["linux-x64", "darwin-arm64"].flatMap((platform) => [
      `Tot-${version}-${platform}.zip`,
      `Tot-${version}-${platform}.manifest.json`,
      `Tot-${version}-${platform}.sha256`,
    ]),
    `Tot-${version}-linux-x64.AppImage`,
    `Tot-${version}-darwin-arm64.zip.blockmap`,
  ];
  if (
    !expected.every((name) =>
      release.assets.some(
        (asset) =>
          asset.name === name && asset.size > 0 && /^sha256:[a-f0-9]{64}$/.test(asset.digest ?? ""),
      ),
    )
  )
    throw new Error("Published assets are incomplete or lack digests; CI copies were retained.");
  return artifacts
    .filter(
      (artifact) =>
        artifact.workflow_run?.id === runId &&
        artifact.workflow_run.head_sha === sha &&
        ["linux-x64", "darwin-arm64", "feed"].some(
          (platform) => artifact.name === `release-${sha}-${platform}`,
        ),
    )
    .map((artifact) => artifact.id);
}
export function cleanupPublishedRelease(runId: number, sha: string, tag: string) {
  const repo = "repos/hapwi/tot";
  const api = (path: string) =>
    JSON.parse(execFileSync("gh", ["api", `${repo}/${path}`], { encoding: "utf8" }));
  const run = api(`actions/runs/${runId}`);
  if (run.head_sha !== sha || run.event !== "push" || run.path !== ".github/workflows/release.yml")
    throw new Error("The release run identity changed.");
  let ref = api(`git/ref/tags/${tag}`).object;
  for (let i = 0; ref.type === "tag" && i < 4; i++) ref = api(`git/tags/${ref.sha}`).object;
  if (ref.type !== "commit" || ref.sha !== sha)
    throw new Error("The published tag does not match this build.");
  const pages = JSON.parse(
    execFileSync(
      "gh",
      ["api", "--paginate", "--slurp", `${repo}/actions/runs/${runId}/artifacts?per_page=100`],
      { encoding: "utf8" },
    ),
  );
  const ids = publishedBuildArtifacts(
    runId,
    sha,
    tag,
    api(`releases/tags/${tag}`),
    pages.flatMap((page: { artifacts: Artifact[] }) => page.artifacts),
  );
  for (const id of ids)
    execFileSync("gh", ["api", "--method", "DELETE", `${repo}/actions/artifacts/${id}`], {
      stdio: "inherit",
    });
  console.log(
    `Removed ${ids.length} published-release CI duplicates. Release downloads and logs remain.`,
  );
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  cleanupPublishedRelease(Number(process.argv[2]), process.argv[3], process.argv[4]);
