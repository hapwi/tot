import test from "node:test";
import assert from "node:assert/strict";
import { publishedBuildArtifacts } from "../scripts/release-cleanup.ts";
const sha = "a".repeat(40),
  tag = "v0.6.0-alpha.7",
  run = 123;
const base = `Tot-${tag.slice(1)}`;
const names = [
  "alpha-linux.yml",
  "install.sh",
  ...["linux-x64", "darwin-arm64"].flatMap((p) => [
    `${base}-${p}.zip`,
    `${base}-${p}.manifest.json`,
    `${base}-${p}.sha256`,
  ]),
  `${base}-linux-x64.AppImage`,
  `${base}-darwin-arm64.zip.blockmap`,
];
const release = {
  draft: false,
  tag_name: tag,
  published_at: "2026-10-23",
  assets: names.map((name) => ({ name, size: 1, digest: `sha256:${sha}${"b".repeat(24)}` })),
};
test("release cleanup selects only this run's published package duplicates", () => {
  const artifact = (id: number, name: string, runId = run) => ({
    id,
    name,
    workflow_run: { id: runId, head_sha: sha },
  });
  assert.deepEqual(
    publishedBuildArtifacts(run, sha, tag, release, [
      artifact(1, `release-${sha}-linux-x64`),
      artifact(2, `release-${sha}-feed`),
      artifact(3, `release-${sha}-darwin-arm64`, 999),
      artifact(4, "unpublished-debug"),
    ]),
    [1, 2],
  );
});
test("draft, incomplete and wrong-release uploads never authorize cleanup", () => {
  for (const value of [
    { ...release, draft: true },
    { ...release, assets: release.assets.slice(1) },
    { ...release, tag_name: "v0.6.0-alpha.6" },
    { ...release, published_at: null },
  ])
    assert.throws(() => publishedBuildArtifacts(run, sha, tag, value, []));
});

test("draft uploads cannot overwrite a published release or another source", async () => {
  const { assertReleaseDraft } = await import("../scripts/release-draft.ts");
  const draft = { draft: true, prerelease: true, tag_name: tag, body: `Source: ${sha}\n` };
  assert.doesNotThrow(() => assertReleaseDraft(draft, tag, sha));
  for (const invalid of [
    { ...draft, draft: false },
    { ...draft, prerelease: false },
    { ...draft, body: "another source" },
  ])
    assert.throws(() => assertReleaseDraft(invalid, tag, sha));
});

test("stable publication requires the stable feed and exact release asset identities", () => {
  const stableTag = "v0.1.0";
  const stable = {
    ...release,
    tag_name: stableTag,
    assets: release.assets.map((asset) => ({
      ...asset,
      name:
        asset.name === "alpha-linux.yml"
          ? "latest-linux.yml"
          : asset.name.replace("0.6.0-alpha.7", "0.1.0"),
    })),
  };
  assert.deepEqual(publishedBuildArtifacts(run, sha, stableTag, stable, []), []);
  assert.throws(() =>
    publishedBuildArtifacts(
      run,
      sha,
      stableTag,
      {
        ...stable,
        assets: stable.assets.map((asset) => ({
          ...asset,
          name: asset.name === "latest-linux.yml" ? "alpha-linux.yml" : asset.name,
        })),
      },
      [],
    ),
  );
});
