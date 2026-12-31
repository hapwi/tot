import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { assertReleaseSource } from "../scripts/release-source.ts";

const script = resolve("scripts/release-draft.ts");
const fakeGithub = String.raw`#!/usr/bin/env bun
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const isPublic = process.argv.some(a=>a.includes("repos/hapwi/tot-releases"));
const file = process.env.RELEASE_FIXTURE + (isPublic ? ".public" : "");
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const input = () => JSON.parse(fs.readFileSync(0, 'utf8'));
let result = null;
try {
  if (args[0] === 'api') {
    const endpoint = args.find(a => a.startsWith('repos/') || a.startsWith('https://'));
    const method = args.includes('--method') ? option('--method') : 'GET';
    if (method !== 'GET') state.writes.push({method, endpoint});
    if (state.lookupFailure && method === 'GET') throw Error('GitHub unavailable');
    if (endpoint === 'repos/hapwi/tot-releases') result = {full_name:'hapwi/tot-releases',private:false,permissions:{push:true}};
    else if (endpoint.endsWith('/git/ref/heads/main')) result = {object:{sha:'a'.repeat(40)}};
    else if (endpoint.includes('/git/matching-refs/')) {
      result = state.tag ? [{ref: 'refs/tags/v1.2.3', object: state.tag}] : [];
    } else if (endpoint.includes('/git/tags/')) {
      result = {object: state.tagObject};
    } else if (endpoint.endsWith('/git/refs') && method === 'POST') {
      if (state.tag) throw Error('Reference already exists');
      state.tag = {type: 'commit', sha: input().sha};
      result = {object: state.tag};
    } else if (/\/releases\?/.test(endpoint)) {
      result = [[...(state.history ?? []), ...(state.release ? [state.release] : [])]];
      if (isPublic) result = result.flat();
    } else if (endpoint.endsWith('/releases') && method === 'POST') {
      state.release = {...input(), id: 42, created_at: '2026-11-01', published_at: null, assets: []};
      result = state.release;
    } else if (endpoint.includes('/releases/assets/') && method === 'GET') {
      const asset = state.release.assets.find(a => a.id === Number(endpoint.split('/').at(-1)));
      process.stdout.write(Buffer.from(asset.bytes, 'base64'));
    } else if (endpoint.includes('/releases/assets/') && method === 'DELETE') {
      const id = Number(endpoint.split('/').at(-1));
      state.release.assets = state.release.assets.filter(a => a.id !== id);
    } else if (endpoint.includes('/assets?name=') && method === 'POST') {
      const name = new URL(endpoint).searchParams.get('name');
      const bytes = fs.readFileSync(option('--input'));
      if (state.release.assets.some(a => a.name === name)) throw Error('Asset exists');
      result = {id: ++state.assetId, name, size: bytes.length, digest: 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64')};
      state.release.assets.push(result);
    } else if (/\/releases\/42(?:\?|$)/.test(endpoint)) {
      if (method === 'PATCH') {
        if (args.includes('--input')) {
          const patch = input();
          if (!patch.tag_name) state.release.tag_name = 'untagged-placeholder';
          Object.assign(state.release, patch);
          if (patch.draft === false) state.release.published_at = "2026-11-01";
        }
        else {
          if (state.failPublication) {
            state.failPublication = false;
            throw Error('Publication temporarily unavailable');
          }
          Object.assign(state.release, {draft: false, prerelease: false, published_at: '2026-11-01', latest: true});
        }
      }
      result = state.release;
    } else throw Error('Unexpected endpoint ' + endpoint);
  } else throw Error('Unexpected gh arguments ' + args.join(' '));
  fs.writeFileSync(file, JSON.stringify(state));
  if (result !== null) {
    if (args.includes('--jq')) process.stdout.write(result.flat().map(({id, tag_name}) => JSON.stringify({id, tag_name})).join('\n'));
    else process.stdout.write(JSON.stringify(result));
  }
} catch (error) {
  fs.writeFileSync(file, JSON.stringify(state));
  process.stderr.write(error.message);
  process.exitCode = 1;
}
`;

function fixture(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "tot-release-retry-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "bin/gh"), fakeGithub, { mode: 0o755 });
  writeFileSync(join(root, "package.json"), '{"version":"1.2.3","type":"module"}');
  writeFileSync(join(root, "scripts/install.sh"), "installer");
  writeFileSync(
    join(root, "scripts/release-notes.ts"),
    "console.log(`Notes\\n\\nSource: ${process.env.GITHUB_SHA}\\n`);",
  );
  const statePath = join(root, "github.json");
  const save = (state: object) => writeFileSync(statePath, JSON.stringify(state));
  save({ release: null, tag: null, assetId: 0, writes: [] });
  writeFileSync(statePath + ".public", readFileSync(statePath));
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Release fixture");
  git("config", "user.email", "release@example.invalid");
  const commit = (message: string) => {
    git("add", "package.json", "scripts");
    git("commit", "-qm", message, "--allow-empty");
    const sha = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", sha);
    return sha;
  };
  const run = (action: string, sha: string, target?: string) =>
    spawnSync(process.execPath, [script, action, "v1.2.3", sha, ...(target ? [target] : [])], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
        TOT_RELEASES_TOKEN: "fixture-only", // The fake gh also exercises the Actions token guard.
        RELEASE_FIXTURE: statePath,
        TOT_RELEASE_ID: "42",
        GITHUB_RUN_ID: "123",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_OUTPUT: "",
        GITHUB_EVENT_NAME: "workflow_dispatch",
        GITHUB_REF: "refs/heads/main",
      },
    });
  const ok = (action: string, sha: string, target?: string) => {
    const result = run(action, sha, target);
    assert.equal(result.status, 0, result.stderr);
  };
  const packages = (sha: string) => {
    for (const target of ["linux-x64", "darwin-arm64"]) {
      const dir = join(root, "out/install", target);
      mkdirSync(dir, { recursive: true });
      const base = `Tot-1.2.3-${target}`;
      const digest = createHash("sha256").update("package").digest("hex");
      for (const name of [
        `${base}.zip`,
        `${base}.sha256`,
        ...(target === "linux-x64"
          ? [`${base}.AppImage`, "latest-linux.yml"]
          : [`${base}.zip.blockmap`, `${base}.dmg`]),
      ])
        writeFileSync(join(dir, name), "package");
      writeFileSync(
        join(dir, `${base}.manifest.json`),
        JSON.stringify({
          version: "1.2.3",
          hostProgram: "blood-v1",
          serviceMode: "supervised-native",
          signing: "Developer ID Application: Fixture (0123456789)",
          notarization: "Notarized and stapled",
          sourceCommit: sha,
          sourceTag: "v1.2.3",
          platform: target.split("-")[0],
          archive: `${base}.zip`,
          sha256: digest,
          ...(target === "linux-x64"
            ? { appImage: `${base}.AppImage`, appImageSha256: digest }
            : { dmg: `${base}.dmg`, dmgSha256: digest, blockmap: `${base}.zip.blockmap`, blockmapSha256: digest }),
        }),
      );
    }
  };
  return { root, commit, run, ok, state, save, packages };
}

test("unpublished failed attempts retain their version, replace stale draft assets and record source history", (t) => {
  const f = fixture(t);
  const first = f.commit("First attempt");
  f.ok("prepare", first);
  f.packages(first);
  f.ok("upload", first, "linux-x64");
  const corrected = f.commit("Correct startup");
  f.ok("prepare", corrected);
  const draft = f.state();
  assert.equal(draft.release.tag_name, "v1.2.3");
  assert.equal(draft.release.target_commitish, corrected);
  assert.deepEqual(
    draft.release.assets.map((a: { name: string }) => a.name),
    ["install.sh"],
  );
  assert.match(draft.release.body, new RegExp(`^Source: ${corrected}$`, "m"));
  assert.ok(draft.release.body.includes(`Attempt: ${first}`));
  assert.ok(draft.release.body.includes(`Attempt: ${corrected}`));
  assert.equal(draft.tag, null);
  assert.equal(JSON.parse(readFileSync(join(f.root, "package.json"), "utf8")).version, "1.2.3");
  f.packages(corrected);
  f.ok("upload", corrected, "linux-x64");
  f.ok("upload", corrected, "darwin-arm64");
  f.save({ ...f.state(), failPublication: true });
  const failedPublication = f.run("publish", corrected);
  assert.notEqual(failedPublication.status, 0);
  assert.match(failedPublication.stderr, /Publication temporarily unavailable/);
  assert.deepEqual(f.state().tag, { type: "commit", sha: corrected });
  assert.equal(f.state().release.draft, true);
  f.ok("publish", corrected);
  const published = f.state();
  assert.deepEqual(published.tag, { type: "commit", sha: corrected });
  assert.equal(published.release.draft, false);
  assert.equal(published.release.prerelease, false);
  assert.equal(published.release.latest, true);
  assert.equal(published.release.assets.length, 11);
  const mirror = JSON.parse(readFileSync(join(f.root, "github.json.public"), "utf8"));
  assert.equal(mirror.tag.sha, "a".repeat(40));
  assert.equal(mirror.release.tag_name, "v1.2.3");
  assert.equal(mirror.release.draft, false);
  assert.equal(mirror.release.assets.length, 10);
  assert.ok(mirror.release.assets.some((a: {name: string}) => a.name === "Tot-1.2.3-darwin-arm64.dmg"));
  assert.doesNotMatch(mirror.release.body, /Attempt:/);
  assert.deepEqual(mirror.release.assets.map((a: {digest:string}) => a.digest).sort(),
    published.release.assets.filter((a: {name:string}) => a.name !== "install.sh")
      .map((a: {digest:string}) => a.digest).sort());
  for (const action of ["prepare", "upload", "publish"]) {
    const result = f.run(action, corrected, action === "upload" ? "linux-x64" : undefined);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unpublished/);
    assert.deepEqual(f.state().writes, published.writes);
  }
});

test("an existing public tag never moves to a corrected source", (t) => {
  const f = fixture(t);
  const first = f.commit("Tagged attempt");
  f.ok("prepare", first);
  const state = f.state();
  state.tag = { type: "tag", sha: "a".repeat(40) };
  state.tagObject = { type: "commit", sha: first };
  f.save(state);
  const corrected = f.commit("Corrected source");
  const result = f.run("prepare", corrected);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /immutable/);
  assert.deepEqual(f.state(), state);
  execFileSync("git", ["checkout", "-q", "--detach", first], { cwd: f.root });
  f.ok("prepare", first);
  assert.deepEqual(f.state().tag, state.tag);
});

test("only an exact tag push or explicit main publication can package a release", () => {
  const env = {
    GITHUB_REPOSITORY: "hapwi/tot",
    GITHUB_SHA: "a".repeat(40),
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    TOT_RELEASE_TAG: "v1.2.3",
  };
  assert.doesNotThrow(() => assertReleaseSource("v1.2.3", env.GITHUB_SHA, env));
  assert.doesNotThrow(() =>
    assertReleaseSource("v1.2.3", env.GITHUB_SHA, {
      ...env,
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/tags/v1.2.3",
      TOT_RELEASE_TAG: "",
    }),
  );
  for (const invalid of [
    { ...env, TOT_RELEASE_TAG: "" },
    { ...env, TOT_RELEASE_TAG: "v1.2.4" },
    { ...env, GITHUB_REF: "refs/heads/feature" },
    { ...env, GITHUB_REPOSITORY: "other/repo" },
    { ...env, GITHUB_SHA: "b".repeat(40) },
    { ...env, GITHUB_EVENT_NAME: "pull_request" },
  ])
    assert.throws(
      () => assertReleaseSource("v1.2.3", env.GITHUB_SHA, invalid),
      /explicit publication/,
    );
});

test("a previously published release cannot be recycled by converting it to a draft", (t) => {
  const f = fixture(t);
  const sha = f.commit("Candidate");
  f.ok("prepare", sha);
  const state = f.state();
  state.release.published_at = "2026-10-31";
  f.save(state);
  for (const action of ["prepare", "upload", "publish"]) {
    const result = f.run(action, sha, action === "upload" ? "linux-x64" : undefined);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unpublished/);
    assert.deepEqual(f.state(), state);
  }
});

test("publication remains blocked until both packages pass and GitHub lookup failures fail closed", (t) => {
  const f = fixture(t);
  const sha = f.commit("Candidate");
  f.ok("prepare", sha);
  const state = f.state();
  assert.notEqual(f.run("publish", sha).status, 0);
  assert.deepEqual(f.state(), state);
  state.lookupFailure = true;
  f.save(state);
  assert.notEqual(f.run("prepare", sha).status, 0);
  assert.deepEqual(f.state(), state);
});

test("release preparation handles history larger than the command output buffer", (t) => {
  const f = fixture(t);
  const sha = f.commit("Release candidate");
  f.save({
    ...f.state(),
    history: [{ id: 41, tag_name: "v1.2.2", body: "x".repeat(2 * 1024 * 1024) }],
  });
  f.ok("prepare", sha);
  assert.equal(f.state().release.target_commitish, sha);
  assert.equal(f.state().tag, null);
});
