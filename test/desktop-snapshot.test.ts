import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { signSnapshot } from "../scripts/desktop-snapshot.ts";
import { planLatestSnapshots, planPublicLatest } from "../scripts/plan-latest-snapshots.ts";
import { assertSnapshotConfig, snapshotIdentity } from "../scripts/snapshot-identity.ts";

test("scheduled and manual snapshots use the clean exact main commit and first-parent order", () => {
  const sha = "b".repeat(40);
  const env = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: "hapwi/tot",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "schedule",
    GITHUB_WORKFLOW_REF: "hapwi/tot/.github/workflows/latest-snapshots.yml@refs/heads/main",
    GITHUB_SHA: sha,
    GITHUB_RUN_ID: "31",
    GITHUB_RUN_ATTEMPT: "1",
  };
  const git = (...args: string[]) =>
    ({
      "status --porcelain --untracked-files=normal": "",
      "rev-parse --is-shallow-repository": "false",
      "rev-list --first-parent origin/main": `${"a".repeat(40)}\n${sha}`,
      [`rev-list --first-parent --count ${sha}`]: "30",
    })[args.join(" ")] ?? assert.fail(args.join(" "));
  const expected = {
    channel: "snapshot",
    sourceRepository: "hapwi/tot",
    sourceBranch: "main",
    sourceCommit: sha,
    sequence: 30,
    workflowRunId: "31",
    workflowRunAttempt: "1",
  };
  assert.deepEqual(snapshotIdentity(".", sha, env, git), expected);
  assert.deepEqual(snapshotIdentity(".", sha, { ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }, git), expected);
  for (const override of [
    { GITHUB_ACTIONS: undefined },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REPOSITORY: "fork/tot" },
    { GITHUB_WORKFLOW_REF: "hapwi/tot/.github/workflows/release.yml@refs/heads/main" },
    { GITHUB_SHA: "a".repeat(40) },
  ]) {
    assert.throws(() => snapshotIdentity(".", sha, { ...env, ...override }, git), /exact main checkout/);
  }
  assert.throws(() => snapshotIdentity(".", sha, { ...env, GITHUB_REF: "refs/heads/topic" }, git));
  assert.throws(() =>
    snapshotIdentity(".", sha, env, (...args) => (args[0] === "status" ? " M file" : git(...args))),
  );
  assert.throws(() =>
    snapshotIdentity(".", sha, env, (...args) =>
      args[2] === "origin/main" ? "a".repeat(40) : git(...args),
    ),
  );
});

test("snapshot setup rejects an unpinned key and unsafe or missing feed bases", () => {
  const environment = {
    TOT_SNAPSHOT_PUBLIC_KEY: "a".repeat(43),
    TOT_SNAPSHOT_BASE_URL: "https://updates.example.test/tot/",
  };
  assert.doesNotThrow(() => assertSnapshotConfig(environment));
  for (const base of ["", "http://updates.example.test/", "https://updates.example.test/tot",
    "https://user:password@updates.example.test/", "https://updates.example.test/?token=value"]) {
    assert.throws(() => assertSnapshotConfig({ ...environment, TOT_SNAPSHOT_BASE_URL: base }), {
      message: "Latest packaging needs a pinned Ed25519 key and an HTTPS feed base ending in /.",
    });
  }
  assert.throws(() => assertSnapshotConfig({ ...environment, TOT_SNAPSHOT_PUBLIC_KEY: "wrong" }));
});

test("only a successful upload for the exact commit and platform suppresses a build", () => {
  const sha = "a".repeat(40);
  const newSha = "b".repeat(40);
  const linux = { target: "linux-x64", runner: "ubuntu-24.04" };
  const mac = { target: "darwin-arm64", runner: "macos-15" };
  const check = (job: number, run: number, conclusion = "success") => ({
    conclusion, app: { slug: "github-actions" },
    details_url: `https://github.com/hapwi/tot/actions/runs/${run}/job/${job}`,
  });
  const run = {
    path: ".github/workflows/latest-snapshots.yml", event: "schedule",
    head_sha: sha, head_branch: "main", head_repository: { full_name: "hapwi/tot" },
  };
  const upload = { name: "Upload verified Latest snapshot", conclusion: "success" };
  const job = { run_id: 19, head_sha: sha, conclusion: "success", steps: [upload] };
  let macCompleted = false;
  const read = (path: string, paginated?: boolean) => {
    const url = new URL(path, "https://api.github.com/");
    const route = url.pathname.replace("/repos/hapwi/tot/", "");
    if (route.startsWith("commits/")) {
      assert.equal(paginated, true);
      assert.equal(url.searchParams.get("filter"), "all");
      assert.equal(url.searchParams.get("status"), "completed");
      const name = url.searchParams.get("check_name");
      if (route === `commits/${newSha}/check-runs`) return [{ check_runs: [] }];
      assert.equal(route, `commits/${sha}/check-runs`);
      if (name === "Build Latest snapshot (linux-x64)")
        return [{ check_runs: [check(1, 16), check(2, 17), check(3, 18)] }, { check_runs: [check(4, 19)] }];
      assert.equal(name, "Build Latest snapshot (darwin-arm64)");
      return [{ check_runs: [check(5, 19, "cancelled"), check(6, 19, "failure"), check(7, 19)] }];
    }
    if (route === "actions/runs/16") return { ...run, path: ".github/workflows/release.yml" };
    if (route === "actions/runs/17") return { ...run, head_sha: newSha };
    if (route === "actions/runs/18") return { ...run, head_repository: { full_name: "fork/tot" } };
    if (route === "actions/runs/19") return run;
    if (route === "actions/jobs/4") return { ...job, name: "Build Latest snapshot (linux-x64)" };
    if (route === "actions/jobs/7") {
      return {
        ...job,
        name: "Build Latest snapshot (darwin-arm64)",
        steps: macCompleted ? [upload] : [{ ...upload, conclusion: "skipped" }],
      };
    }
    assert.fail(route);
  };
  assert.deepEqual(planLatestSnapshots(sha, read), [mac]);
  macCompleted = true;
  assert.deepEqual(planLatestSnapshots(sha, read), []);
  assert.deepEqual(planLatestSnapshots(newSha, read), [linux, mac]);
  assert.throws(() => planLatestSnapshots(sha, () => { throw new Error("API unavailable"); }), /API unavailable/);
});

test("the Latest descriptor signs the exact commit, platform and asset bytes with the pinned key", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "jwk" }).x!;
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const payload = { sourceCommit: "a".repeat(40), target: "linux-x64", digest: "a".repeat(64) };
  const signed = signSnapshot(payload, pem, pub);
  const bytes = Buffer.from(signed.payload, "base64");
  const signature = Buffer.from(signed.signature, "base64");
  assert.deepEqual(JSON.parse(bytes.toString()), payload);
  assert.equal(verify(null, bytes, publicKey, signature), true);
  assert.equal(
    verify(
      null,
      Buffer.from(JSON.stringify({ ...payload, target: "darwin-arm64" })),
      publicKey,
      signature,
    ),
    false,
  );
  assert.throws(() => signSnapshot(payload, pem, "wrong"), /pinned Ed25519/);
});

test("public Latest skips current targets, renews near expiry, and never rolls a pointer backward", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "jwk" }).x!;
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const sha = "a".repeat(40);
  const now = 2_000_000;
  const payload = {
    schemaVersion: 1, channel: "snapshot", sourceRepository: "hapwi/tot", sourceBranch: "main",
    sourceCommit: sha, sequence: 20, target: "linux-x64",
    issuedAt: now - 100, expiresAt: now + 3 * 86400,
  };
  const published = (fields: Record<string, unknown> = {}) =>
    signSnapshot({ ...payload, ...fields }, pem, pub);
  const read = () => [{ check_runs: [] }];
  const plan = (linux: unknown) =>
    planPublicLatest(sha, 20, pub, read, (t) => t === "linux-x64" ? linux : undefined, now);
  assert.deepEqual(plan(published()), {
    include: [{ target: "darwin-arm64", runner: "macos-15" }],
    promote: [{ target: "darwin-arm64", mode: "build" }],
  });
  assert.deepEqual(plan(published({ expiresAt: now + 60 })).promote, [
    { target: "linux-x64", mode: "renew" }, { target: "darwin-arm64", mode: "build" },
  ]);
  assert.throws(() => plan(published({ sequence: 21 })), /conflicts/);
  assert.throws(() => plan(published({ sourceCommit: "b".repeat(40) })), /conflicts/);
  assert.throws(() => plan(published({ target: "darwin-arm64" })), /Invalid signed/);
  assert.throws(() => plan({ ...published(), signature: "invalid" }), /Invalid Latest signature/);
});

test("public Latest retries publication using the exact retained package rather than rebuilding it", () => {
  const { publicKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "jwk" }).x!;
  const sha = "a".repeat(40);
  const target = "linux-x64";
  const read = (path: string) => {
    if (path.includes("check-runs")) {
      if (!new URL(path, "https://api.github.com/").searchParams.get("check_name")!.includes(target))
        return [{ check_runs: [] }];
      return [{ check_runs: [{
        conclusion: "success", app: { slug: "github-actions" },
        details_url: "https://github.com/hapwi/tot/actions/runs/19/job/4",
      }] }];
    }
    if (path.endsWith("/runs/19")) return {
      path: ".github/workflows/latest-snapshots.yml", event: "schedule",
      head_sha: sha, head_branch: "main", head_repository: { full_name: "hapwi/tot" },
    };
    if (path.endsWith("/jobs/4")) return {
      run_id: 19, head_sha: sha, name: `Build Latest snapshot (${target})`, conclusion: "success",
      steps: [{ name: "Upload verified Latest snapshot", conclusion: "success" }],
    };
    if (path.includes("/runs/19/artifacts")) return [{ artifacts: [
      { name: `latest-${sha}-${target}-2`, id: 100, expired: true },
      { name: `latest-${sha}-${target}-1`, id: 99, expired: false },
      { name: `latest-${"b".repeat(40)}-${target}-9`, id: 98, expired: false },
    ] }];
    assert.fail(path);
  };
  const plan = planPublicLatest(sha, 20, pub, read, () => undefined);
  assert.deepEqual(plan.include, [{ target: "darwin-arm64", runner: "macos-15" }]);
  assert.deepEqual(plan.promote, [
    { target, mode: "reuse", runId: 19, artifactId: 99 },
    { target: "darwin-arm64", mode: "build" },
  ]);
});
