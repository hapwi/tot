import test from "node:test";
import assert from "node:assert/strict";
import { assertReleaseSource } from "../scripts/release-source.ts";
import {
  assertSourceBundleHead,
  buildLocalPackages,
  validateLocalProof,
} from "../scripts/release-local.ts";
import { releaseAssetNames } from "../scripts/release-draft.ts";

test("local source authorization is exact and cannot replace a GitHub Actions gate", () => {
  const sha = "a".repeat(40),
    env = { TOT_LOCAL_RELEASE_TAG: "v1.2.3", TOT_LOCAL_RELEASE_COMMIT: sha };
  assert.doesNotThrow(() => assertReleaseSource("v1.2.3", sha, env));
  for (const changed of [
    { ...env, GITHUB_ACTIONS: "true" },
    { ...env, TOT_LOCAL_RELEASE_TAG: "v1.2.4" },
    { ...env, TOT_LOCAL_RELEASE_COMMIT: "b".repeat(40) },
  ])
    assert.throws(() => assertReleaseSource("v1.2.3", sha, changed), /exact/);
});

test("offline native builds accept only the exact main ref from a verified source bundle", () => {
  const sha = "a".repeat(40);
  assert.doesNotThrow(() => assertSourceBundleHead(`${sha} refs/heads/main\n`, sha));
  assert.throws(
    () => assertSourceBundleHead(`${"b".repeat(40)} refs/heads/main`, sha),
    /exact release commit/,
  );
  assert.throws(
    () => assertSourceBundleHead(`${sha} refs/heads/other`, sha),
    /exact release commit/,
  );
});

test("local publication evidence must match native platform, commit, checks and every uploaded digest", () => {
  for (const target of ["linux-x64", "darwin-arm64"]) {
    const proof = {
      format: 1 as const,
      version: "1.2.3",
      sourceCommit: "a".repeat(40),
      target,
      checkedAt: "2026-11-11T00:00:00Z",
      checks: ["assets", "isolated-startup", "focused-harness"],
      assets: releaseAssetNames("1.2.3", target).map((name) => ({ name, sha256: "b".repeat(64) })),
    };
    const check = (value = proof, digest = () => "b".repeat(64)) =>
      validateLocalProof(value, "1.2.3", "a".repeat(40), target, digest);
    assert.doesNotThrow(() => check());
    assert.throws(() => check({ ...proof, sourceCommit: "c".repeat(40) }), /mismatched/);
    assert.throws(() => check({ ...proof, target: "wrong" }), /mismatched/);
    assert.throws(() => check({ ...proof, checks: ["assets"] }), /mismatched/);
    assert.throws(() => check({ ...proof, assets: proof.assets.slice(1) }), /mismatched/);
    assert.throws(() => check(proof, () => "d".repeat(64)), /mismatched/);
  }
});

test("the Linux harness overlaps packaging but a failure waits for the package lane to exit", async () => {
  const harness = Promise.withResolvers<void>();
  const desktop = Promise.withResolvers<void>();
  const commands: string[][] = [];
  const build = buildLocalPackages("linux-x64", async (script, ...args) => {
    commands.push([script, ...args]);
    if (script === "scripts/check-local.ts") await harness.promise;
    if (script === "scripts/desktop-build.ts") await desktop.promise;
  });
  assert.deepEqual(commands, [
    ["scripts/check-local.ts"],
    ["scripts/desktop-build.ts", "linux-x64"],
  ]);
  let failed = false;
  const rejected = assert.rejects(build, /harness failed/).then(() => {
    failed = true;
  });
  harness.reject(new Error("harness failed"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(failed, false, "the build must not finish with the package lane active");
  desktop.resolve();
  await rejected;
  assert.deepEqual(commands.at(-1), ["scripts/release-build.ts"]);
});
