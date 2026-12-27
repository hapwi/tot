import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { stageSnapshotHistory, changelogAdditions } from "../scripts/desktop-snapshot-history.ts";
import { signSnapshot } from "../scripts/desktop-snapshot.ts";

test("snapshot history stages ordered signed pages from exact promoted commits", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tot-snapshot-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  git("init", "-b", "main");
  git("config", "user.email", "fixture@example.test");
  git("config", "user.name", "Fixture");
  const { privateKey: key, publicKey } = generateKeyPairSync("ed25519");
  const privateKey = key.export({ type: "pkcs8", format: "pem" }).toString();
  const pinnedKey = publicKey.export({ format: "jwk" }).x!;
  const descriptors: string[] = [];
  const target = "linux-x64";
  let changelog = "## Unreleased\n\n";
  let commit = "";
  for (let sequence = 1; sequence <= 8; sequence++) {
    changelog += `- Feature ${sequence}\n`;
    await writeFile(join(root, "CHANGELOG.md"), changelog);
    git("add", "CHANGELOG.md");
    git("commit", "-m", `Fixture ${sequence}`);
    commit = git("rev-parse", "HEAD");
    const descriptor = join(root, `snapshot-${sequence}.json`);
    const envelope = signSnapshot({
      schemaVersion: 1, channel: "snapshot", target, sequence, sourceCommit: commit,
      sourceRepository: "hapwi/tot", sourceBranch: "main", issuedAt: 1796409000 + sequence,
    }, privateKey, pinnedKey);
    await writeFile(descriptor, JSON.stringify(envelope));
    descriptors.push(descriptor);
  }
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const output = join(root, "out");
  await stageSnapshotHistory({ root, output, target, descriptors, privateKey, pinnedKey });
  const directory = join(output, "snapshots", `8-${commit}`);
  const current = await readFile(join(directory, "history-linux-x64-1.json"));
  const older = await readFile(join(directory, "history-linux-x64-2.json"));
  const parsed = (body: Buffer) => JSON.parse(Buffer.from(JSON.parse(body.toString()).payload, "base64").toString());
  assert.deepEqual(parsed(current).entries.map((entry: { sequence: number }) => entry.sequence), [8, 7, 6, 5, 4, 3]);
  assert.deepEqual(parsed(current).entries[0].notes, ["Feature 8"]);
  assert.deepEqual(parsed(older).entries[1].notes, []);
  assert.equal(parsed(current).nextSha256, createHash("sha256").update(older).digest("hex"));
  assert.equal(parsed(older).nextSha256, undefined);
  const first = JSON.parse(await readFile(descriptors[0], "utf8"));
  await writeFile(descriptors[0], JSON.stringify({ ...first, signature: "invalid" }));
  await assert.rejects(stageSnapshotHistory({ root, output, target, descriptors, privateKey, pinnedKey }), /Unverified snapshot descriptor/);
  assert.deepEqual(changelogAdditions("-- Moved\n+- Moved\n+- New"), { notes: ["New"], shortened: false });
  assert.equal(changelogAdditions(`+- ${"a".repeat(1000)}`).shortened, true);
});
