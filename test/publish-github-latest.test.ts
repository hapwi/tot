import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { encodeSnapshotHistory, readSnapshotHistory } from "../scripts/desktop-snapshot-history.ts";
import { signSnapshot } from "../scripts/desktop-snapshot.ts";
import {
  githubClient, publishGithubLatest, renewGithubLatest, verifyLatestPointer,
} from "../scripts/publish-github-latest.ts";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "jwk" }).x!;
const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const sha = "b".repeat(40);
const former = "a".repeat(40);
const prior = "c".repeat(40);
const time = 2_000_000_000;
const feed = "repos/hapwi/tot-releases";
const updateSha = "d".repeat(40);
const tag = `snapshot-30-${sha}-linux-x64`;
const formerTag = `snapshot-29-${former}-linux-x64`;
const historyName = "history-linux-x64-1.json";
const bodyWithHistory = (bytes: Buffer) => `## What changed\n\n<!-- TOT-SIGNED-SNAPSHOT-HISTORY\n${bytes.toString()}-->`;
const decodeHistory = (bytes: Buffer) =>
  JSON.parse(Buffer.from(JSON.parse(bytes.toString()).payload, "base64").toString());
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const signed = (value: unknown) => Buffer.from(JSON.stringify(signSnapshot(value, pem, key)) + "\n");
const env = {
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY: "hapwi/tot",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "schedule",
  GITHUB_WORKFLOW_REF: "hapwi/tot/.github/workflows/latest-snapshots.yml@refs/heads/main",
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "31",
  GITHUB_RUN_ATTEMPT: "1",
  TOT_SNAPSHOT_PUBLIC_KEY: key,
  TOT_SNAPSHOT_SIGNING_KEY: pem,
};
const git = (...args: string[]) =>
  ({
    "rev-parse HEAD": sha,
    "status --porcelain --untracked-files=normal": "",
    "rev-parse --is-shallow-repository": "false",
    "rev-list --first-parent origin/main": `${sha}\n${former}\n${prior}`,
    [`rev-list --first-parent --count ${sha}`]: "30",
    [`rev-list --first-parent --count ${former}`]: "29",
    [`diff --no-ext-diff --no-color --unified=0 ${former} ${sha} -- CHANGELOG.md`]: "+- Latest improvement",
  })[args.join(" ")] ?? assert.fail(args.join(" "));

function snapshot(target: "linux-x64" | "darwin-arm64" = "linux-x64") {
  const version = "2.30.2";
  const base = `Tot-${version}-${target}`;
  const archiveBytes = Buffer.from("archive fixture");
  const appImageBytes = Buffer.from("appimage fixture");
  const detail = (name: string, bytes: Buffer) => ({ name, size: bytes.length, sha256: hash(bytes) });
  const [platform, arch] = target.split("-");
  const archive = detail(`${base}.zip`, archiveBytes);
  const appImage = target === "linux-x64" ? detail(`${base}.AppImage`, appImageBytes) : undefined;
  const manifestBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1, shell: "rune-native", channel: "snapshot", sourceRepository: "hapwi/tot",
    sourceBranch: "main", sourceCommit: sha, sequence: 30, version, platform, arch,
    archive: archive.name, sha256: archive.sha256,
    ...(appImage ? { appImage: appImage.name, appImageSha256: appImage.sha256 } : {}),
  }));
  const manifest = detail(`${base}.manifest.json`, manifestBytes);
  const payload = {
    schemaVersion: 1, channel: "snapshot", sourceRepository: "hapwi/tot", sourceBranch: "main",
    sourceCommit: sha, version, sequence: 30, target, issuedAt: time - 30, expiresAt: time + 200000,
    assets: { manifest, archive, ...(appImage ? { appImage } : {}) },
  };
  return { payload, files: new Map([
    [manifest.name, manifestBytes], [archive.name, archiveBytes],
    ...(appImage ? [[appImage.name, appImageBytes] as const] : []),
  ]) };
}

async function stage(t: { after: (callback: () => Promise<void>) => void }, target: "linux-x64" | "darwin-arm64" = "linux-x64") {
  const example = snapshot(target);
  const folder = await mkdtemp(join(tmpdir(), "tot-publisher-test-"));
  t.after(() => rm(folder, { recursive: true }));
  const storage = join(folder, "snapshots", `30-${sha}`);
  await mkdir(storage, { recursive: true });
  await Promise.all([...example.files].map(([name, bytes]) => writeFile(join(storage, name), bytes)));
  const pointer = join(folder, `latest-${target}.json`);
  await writeFile(pointer, signed(example.payload));
  return { ...example, folder, pointer, storage };
}

type Release = { id: number; tag_name: string; prerelease: boolean; draft: boolean; immutable: boolean; target_commitish: string; body?: string };
type Row = { name: string; state: string; size: number; digest: string };
function demo() {
  const { files } = snapshot();
  const log: string[] = [];
  const assets: Row[] = [];
  const uploaded = new Map<string, Buffer>();
  const previousHistory = new Map<string, Buffer>();
  const state = {
    repository: "hapwi/tot-releases", protected: true, immutable: true, pointer: undefined as Buffer | undefined,
    release: undefined as Release | undefined, collision: false, patchFailure: false, priorUnavailable: false,
  };
  const exact = (file: string) => {
    const content = files.get(file) ?? uploaded.get(file)!;
    assert.ok(content);
    return row(file, content);
  };
  const row = (name: string, content: Buffer) => ({
    name, state: "uploaded", size: content.length, digest: `sha256:${hash(content)}`,
  });
  const setRelease = (draft: boolean, body = state.release?.body) => state.release = {
    id: 2, tag_name: tag, prerelease: true, draft, immutable: !draft, target_commitish: "main", body,
  };
  const ok = (value: unknown, status = 200) => ({ status, value });
  const github = {
    api(method: "GET" | "POST" | "PATCH" | "PUT", path: string, body?: Record<string, unknown>) {
      log.push(`${method} ${path}`);
      if (method === "GET") {
        if (path === feed) return ok({ full_name: state.repository, private: false, default_branch: "main" });
        if (path === `${feed}/branches/latest-feed`) return ok({ name: "latest-feed", protected: state.protected });
        if (path === `${feed}/immutable-releases`) return ok({ enabled: state.immutable });
        if (path === `${feed}/contents/latest-linux-x64.json?ref=latest-feed`)
          return state.pointer ? ok({ type: "file", path: "latest-linux-x64.json", encoding: "base64",
            content: state.pointer.toString("base64").replace(/.{40}/g, "$&\n"), sha: updateSha }) : ok(null, 404);
        if (path === `${feed}/releases/tags/${formerTag}`) {
          if (state.priorUnavailable) return ok(null, 503);
          const notes = previousHistory.get(historyName);
          return ok({ id: 1, tag_name: formerTag, prerelease: true, draft: false, immutable: true,
            target_commitish: "main", body: notes ? bodyWithHistory(notes) : undefined });
        }
        if (path === `${feed}/releases/1/assets?per_page=100&page=1`)
          return ok([...Array.from(files, ([name, bytes]) => row(name, bytes)),
            ...Array.from(previousHistory, ([name, bytes]) => row(name, bytes))]);
        if (path === `${feed}/releases/tags/${tag}`)
          return state.release && !state.release.draft ? ok(state.release) : ok(null, 404);
        if (path === `${feed}/releases?per_page=100&page=1`) return ok(state.release ? [state.release] : []);
        if (path === `${feed}/releases/2/assets?per_page=100&page=1`) return ok(assets);
      }
      if (method === "POST" && path === `${feed}/releases`) {
        const { body: description, ...fields } = body!;
        assert.deepEqual(fields, { tag_name: tag, target_commitish: "main", name: tag,
          draft: true, prerelease: true, make_latest: "false" });
        assert.equal(typeof description, "string");
        return ok(setRelease(true, description as string), 201);
      }
      if (method === "PATCH" && path === `${feed}/releases/2`) {
        assert.deepEqual(body, { draft: false, prerelease: true, make_latest: "false" });
        const hasNotes = Boolean(state.release?.body);
        assert.equal(assets.length, files.size + Number(hasNotes));
        assert.equal(assets.some((asset) => asset.name === historyName), hasNotes);
        if (state.patchFailure) return ok(null, 503);
        return ok(setRelease(false));
      }
      if (method === "PUT" && path === `${feed}/contents/latest-linux-x64.json`) {
        assert.equal(body?.branch, "latest-feed");
        assert.equal(body?.sha, state.pointer ? updateSha : undefined);
        if (state.collision) return ok(null, 409);
        const previous = state.pointer;
        state.pointer = Buffer.from(String(body?.content), "base64");
        return ok({}, previous ? 200 : 201);
      }
      return assert.fail(`${method}: ${path}`);
    },
    upload(tagName: string, uploads: string[]) {
      assert.equal(tagName, tag);
      assert.ok(state.release?.draft);
      log.push(`UPLOAD ${uploads.map((file) => basename(file)).join(" ")}`);
      for (const path of uploads) {
        const file = basename(path);
        assert.ok(!assets.some((a) => a.name === file));
        uploaded.set(file, readFileSync(path));
        assets.push(exact(file));
      }
    },
  };
  const context = { root: ".", target: "linux-x64", environment: env, git, now: () => time, github };
  const writes = () => log.filter((event) => !event.startsWith("GET "));
  return { state, assets, files, exact, setRelease, context, log, writes, uploaded, previousHistory };
}

test("publishes exact assets from a draft and moving the pointer always comes last", async (t) => {
  const f = await stage(t);
  const d = demo();
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.deepEqual(d.state.pointer, signed(f.payload));
  const notes = await readSnapshotHistory(f.payload, f.payload.target, key, async (name) => d.uploaded.get(name));
  assert.deepEqual(notes.map(({ sequence, notes }) => [sequence, notes]), [[30, []]]);
  assert.match(d.state.release?.body ?? "", /No desktop change notes were recorded/);
  assert.deepEqual(d.writes().map((event) => event.split(" ")[0]), ["POST", "UPLOAD", "PATCH", "PUT"]);
  d.log.length = 0;
  assert.equal(await publishGithubLatest(d.context, f.folder), "already-current");
  assert.deepEqual(d.writes(), []);
});

test("publishes a verified build after main advances past its commit", async (t) => {
  const f = await stage(t);
  const d = demo();
  const advanced = (...args: string[]) => args.join(" ") === "rev-list --first-parent origin/main"
    ? `${"e".repeat(40)}\n${git(...args)}`
    : git(...args);
  assert.equal(await publishGithubLatest({ ...d.context, git: advanced }, f.folder), "published");
  assert.deepEqual(d.state.pointer, signed(f.payload));
});

test("resumes only exact draft assets and never overwrites, even with matching size", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.setRelease(true);
  const a = d.exact(f.payload.assets.archive.name);
  d.assets.push({ ...a, digest: `sha256:${"f".repeat(64)}` });
  await assert.rejects(publishGithubLatest(d.context, f.folder), /signed digest/);
  assert.deepEqual(d.writes(), []);
  d.assets[0] = a;
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.match(d.writes()[0], /^UPLOAD /);
  assert.ok(!d.writes()[0].includes(a.name));
});

test("a concurrent pointer move is not overwritten and a rerun reuses the release", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.state.pointer = signed({ ...f.payload, sequence: 29, sourceCommit: former });
  const old = d.state.pointer;
  d.state.collision = true;
  await assert.rejects(publishGithubLatest(d.context, f.folder), /HTTP 409/);
  assert.deepEqual(d.state.pointer, old);
  assert.equal(d.state.release?.immutable, true);
  d.log.length = 0;
  d.state.collision = false;
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.deepEqual(d.writes(), [`PUT ${feed}/contents/latest-linux-x64.json`]);
});

test("publishes exact candidate notes and carries only verified earlier history", async (t) => {
  const f = await stage(t);
  const d = demo();
  const previous = { ...f.payload, sequence: 29, sourceCommit: former, issuedAt: time - 40 };
  d.state.pointer = signed(previous);
  const entries = [
    { sequence: 29, sourceCommit: former, issuedAt: time - 60, notes: ["Earlier notes"], shortened: false },
    { sequence: 28, sourceCommit: prior, issuedAt: time - 90, notes: ["Older notes"], shortened: false },
  ];
  for (const [name, bytes] of encodeSnapshotHistory(entries, f.payload.target, pem, key)) {
    d.previousHistory.set(name, bytes);
  }
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.deepEqual(decodeHistory(d.uploaded.get(historyName)!).entries.map((entry: { notes: string[] }) => entry.notes),
    [["Latest improvement"], ["Earlier notes"], ["Older notes"]]);
  assert.match(d.state.release?.body ?? "", /- Latest improvement/);
  assert.deepEqual(d.state.pointer, signed(f.payload));

  const bad = demo();
  bad.state.pointer = signed(previous);
  bad.previousHistory.set(historyName,
    encodeSnapshotHistory(entries, "darwin-arm64", pem, key).get("history-darwin-arm64-1.json")!);
  assert.equal(await publishGithubLatest(bad.context, f.folder), "published");
  assert.deepEqual(decodeHistory(bad.uploaded.get(historyName)!).entries.map((entry: { notes: string[] }) => entry.notes),
    [["Latest improvement"], []]);
});

test("draft retry uses exact signed notes even when older history disappears", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.state.pointer = signed({ ...f.payload, sequence: 29, sourceCommit: former });
  d.state.patchFailure = true;
  await assert.rejects(publishGithubLatest(d.context, f.folder), /HTTP 503/);
  const exact = d.uploaded.get(historyName);
  assert.ok(exact);
  d.state.patchFailure = false;
  d.state.priorUnavailable = true;
  d.log.length = 0;
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.deepEqual(d.uploaded.get(historyName), exact);
  assert.deepEqual(d.writes().map((event) => event.split(" ")[0]), ["PATCH", "PUT"]);
  assert.ok(!d.log.some((event) => event.includes(formerTag)));
});

test("can promote an immutable pre-notes snapshot without modifying its release", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.setRelease(false);
  d.assets.push(...[...d.files.keys()].map(d.exact));
  assert.equal(await publishGithubLatest(d.context, f.folder), "published");
  assert.deepEqual(d.writes(), [`PUT ${feed}/contents/latest-linux-x64.json`]);
  assert.equal(d.uploaded.size, 0);
});

test("older, conflicting and forged pointers never mutate a release or pointer", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.state.pointer = signed({ ...f.payload, sequence: 31, sourceCommit: former });
  assert.equal(await publishGithubLatest(d.context, f.folder), "superseded");
  d.state.pointer = signed({ ...f.payload, sequence: 30, sourceCommit: former });
  await assert.rejects(publishGithubLatest(d.context, f.folder), /conflicts/);
  d.state.pointer = Buffer.from("{}");
  await assert.rejects(publishGithubLatest(d.context, f.folder));
  assert.deepEqual(d.writes(), []);
});

test("unexpected repositories, unprotected branches and mutable targets fail closed", async (t) => {
  const f = await stage(t);
  const d = demo();
  d.state.repository = "transferred/tot-releases";
  await assert.rejects(publishGithubLatest(d.context, f.folder), /official public/);
  d.state.repository = "hapwi/tot-releases";
  d.state.protected = false;
  await assert.rejects(publishGithubLatest(d.context, f.folder), /protect/);
  d.state.protected = true;
  d.state.immutable = false;
  await assert.rejects(publishGithubLatest(d.context, f.folder), /immutable releases/);
  d.setRelease(false);
  d.state.release!.immutable = false;
  await assert.rejects(publishGithubLatest(d.context, f.folder), /not immutable/);
  assert.deepEqual(d.writes(), []);
});

test("tampered bytes, symlinks, expiry and wrong workflow fail before GitHub", async (t) => {
  const f = await stage(t);
  const d = demo();
  await assert.rejects(publishGithubLatest({ ...d.context, environment: { ...env, GITHUB_REF: "refs/heads/topic" } }, f.folder), /exact main checkout/);
  await writeFile(f.pointer, signed({ ...f.payload, issuedAt: time - 400000, expiresAt: time }));
  await assert.rejects(publishGithubLatest(d.context, f.folder), /expired/);
  await writeFile(f.pointer, signed(f.payload));
  const file = join(f.storage, f.payload.assets.archive.name);
  await writeFile(file, Buffer.alloc(f.payload.assets.archive.size));
  await assert.rejects(publishGithubLatest(d.context, f.folder), /Staged asset digest changed/);
  await rm(file);
  await writeFile(join(f.folder, "outside-archive"), f.files.get(f.payload.assets.archive.name)!);
  await symlink(join(f.folder, "outside-archive"), file);
  await assert.rejects(publishGithubLatest(d.context, f.folder));
  assert.deepEqual(d.log, []);
});

test("verifies platform asset names and uses only the official publisher target", () => {
  const mac = snapshot("darwin-arm64").payload;
  assert.equal(verifyLatestPointer(signed(mac), "darwin-arm64", key, time).assets.appImage, undefined);
  assert.throws(() => verifyLatestPointer(signed(mac), "linux-x64", key, time), /platform/);
  assert.throws(() => verifyLatestPointer(signed({ ...mac, assets:
    { ...mac.assets, manifest: { ...mac.assets.manifest, name: "../secret" } } }), "darwin-arm64", key, time),
    /metadata/);
});

test("renewal only changes validity dates after checking immutable release assets", () => {
  const { payload } = snapshot();
  const d = demo();
  assert.equal(renewGithubLatest(d.context), "not-current");
  d.state.pointer = signed({ ...payload, sourceCommit: former });
  assert.equal(renewGithubLatest(d.context), "not-current");
  d.state.pointer = signed(payload);
  assert.equal(renewGithubLatest(d.context), "fresh");
  const expired = { ...payload, issuedAt: time - 400000, expiresAt: time - 1 };
  d.state.pointer = signed(expired);
  assert.throws(() => renewGithubLatest(d.context), /not visible/);
  d.setRelease(false);
  assert.throws(() => renewGithubLatest(d.context), /every exact asset/);
  d.assets.push(...[...d.files.keys()].map(d.exact));
  assert.equal(renewGithubLatest(d.context), "renewed");
  assert.deepEqual(verifyLatestPointer(d.state.pointer, "linux-x64", key, time), {
    ...payload, issuedAt: time, expiresAt: time + 7 * 86400,
  });
  assert.deepEqual(d.writes(), [`PUT ${feed}/contents/latest-linux-x64.json`]);
});

test("the gh process adapter pins GitHub, sends JSON by stdin, and ignores failed stderr", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "tot-gh-shim-"));
  t.after(() => rm(folder, { recursive: true }));
  const wrapper = join(folder, "gh");
  await writeFile(wrapper, `#!/bin/sh
    test "$GH_HOST" = github.com || exit 101
    test "$GH_PROMPT_DISABLED" = 1 || exit 102
    test "$GH_TOKEN" = fake-token || exit 103
    if [ "$1" = api ]; then
      test "$2" = --hostname && test "$3" = github.com || exit 104
      [ "$7" = "repos/hapwi/tot-releases/contents/latest-linux-x64.json" ] || exit 105
      if [ "$6" = PUT ]; then
        test "$8" = --input && test "$9" = - || exit 107
        IFS= read -r payload
        test "$payload" = '{"content":"fixture"}' || exit 108
        printf 'HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"ok":true}'
        exit 0
      fi
      printf 'HTTP/2.0 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"bad":"not propagated"}'
      printf 'fake authentication failure' >&2
      exit 1
    fi
    [ "$1" = release ] && [ "$2" = upload ] && [ "$4" = --repo ] &&
      [ "$5" = github.com/hapwi/tot-releases ] && [ "$6" = -- ] || exit 106
  `);
  await chmod(wrapper, 0o700);
  const gh = githubClient({ PATH: folder, HOME: folder, GH_TOKEN: "fake-token" });
  assert.deepEqual(gh.api("GET", `${feed}/contents/latest-linux-x64.json`), { status: 404, value: null });
  assert.deepEqual(gh.api("PUT", `${feed}/contents/latest-linux-x64.json`, { content: "fixture" }),
    { status: 200, value: { ok: true } });
  assert.doesNotThrow(() => gh.upload(tag, ["/tmp/exact.zip"]));
});
