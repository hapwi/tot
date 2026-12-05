import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import test from "node:test";
import { signSnapshot } from "../scripts/desktop-snapshot.ts";
import { snapshotIdentity } from "../scripts/snapshot-identity.ts";

test("a snapshot uses the clean dispatched main commit and its first-parent order", () => {
  const sha = "b".repeat(40);
  const env = {
    GITHUB_REPOSITORY: "hapwi/tot",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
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
  assert.deepEqual(snapshotIdentity(".", sha, env, git), {
    channel: "snapshot",
    sourceRepository: "hapwi/tot",
    sourceBranch: "main",
    sourceCommit: sha,
    sequence: 30,
    workflowRunId: "31",
    workflowRunAttempt: "1",
  });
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
