import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { chunkSize } from "../foundry/snapshots.ts";
import { contributorKey, sharedProjectWork, workspaceDiscussion } from "../foundry/workspace.ts";
import { Store } from "../src/store.ts";

type Actor = Parameters<typeof sharedProjectWork>[1];
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const compact = { format: "compact" };
const legacy = { format: "legacy" };
const range = (bytes: Buffer, offset: number, eof: boolean) => ({
  encoding: "base64",
  data: bytes.toString("base64"),
  offset,
  nextOffset: offset + bytes.length,
  eof,
});

function fixture(t: test.TestContext, linked = false) {
  const dir = mkdtempSync(join(tmpdir(), "tot-compact-"));
  const root = join(dir, "source");
  const managedRoot = join(dir, "workspaces");
  const checkout = join(managedRoot, "a".repeat(64));
  mkdirSync(root);
  if (!linked) mkdirSync(checkout, { recursive: true });
  const owner: Actor = {
    environmentId: "env",
    originId: "request",
    projectId: "project",
    managedRoot: linked ? undefined : managedRoot,
    checkout,
    root,
    threadId: "integration-owner",
    parentId: "tot-project-bot:project",
    runId: "owner-run",
  };
  const worker: Actor = {
    ...owner,
    parentId: owner.threadId,
    threadId: "thread:delegated-task:command%3Amcp%3Acredential%3Adelegate-task%3A" +
      contributorKey(owner.threadId, checkout, "edit"),
    runId: "editor-run",
  };
  const data = join(dir, "state");
  let store = new Store(data);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const call = (action: string, args: Record<string, unknown> = {}, actor = owner) =>
    sharedProjectWork(store, actor, { action, ...args });
  return {
    root, owner, worker, call,
    get store() { return store; },
    reopen() {
      store.close();
      store = new Store(data);
    },
  };
}

test("managed inspect is metadata-first and reads byte-exact bounded ranges", (t) => {
  const f = fixture(t);
  const unicode = "A🙂éZ\n";
  const utf8 = Buffer.from(unicode);
  const binary = Buffer.alloc(chunkSize + 5, 0x88);
  binary.set([0, 255, 128, 64, 1], chunkSize);
  writeFileSync(join(f.root, "unicode.txt"), utf8);
  chmodSync(join(f.root, "unicode.txt"), 0o755);
  writeFileSync(join(f.root, "binary.bin"), binary);
  writeFileSync(join(f.root, "empty.txt"), "");
  chmodSync(join(f.root, "binary.bin"), 0o644);
  chmodSync(join(f.root, "empty.txt"), 0o644);
  const opened = f.call("open", { paths: ["unicode.txt", "binary.bin", "empty.txt"] });
  assert.ok("head" in opened && typeof opened.head === "string");
  const snapshot = opened.head;
  const inspect = (path: string, args: Record<string, unknown> = {}) =>
    f.call("inspect", { path, ...compact, ...args });
  const metadata = {
    path: "unicode.txt", blob: digest(utf8), mode: 0o755, snapshot, size: utf8.length,
  };
  assert.deepEqual(inspect("unicode.txt"), metadata);
  assert.deepEqual(inspect("unicode.txt", { length: 3 }), {
    ...metadata, ...range(utf8.subarray(0, 3), 0, false),
  });
  assert.deepEqual(inspect("unicode.txt", { version: metadata.blob, offset: 2 }), {
    ...metadata, ...range(utf8.subarray(2), 2, true),
  });
  assert.deepEqual(inspect("unicode.txt", legacy), {
    blob: metadata.blob, mode: 0o755, text: unicode, size: utf8.length,
  });
  assert.deepEqual(f.call("inspect", { path: "unicode.txt" }), inspect("unicode.txt", legacy));

  const binaryMeta = {
    path: "binary.bin", blob: digest(binary), mode: 0o644, snapshot, size: binary.length,
  };
  assert.deepEqual(inspect("binary.bin", { offset: chunkSize - 2, length: 6 }), {
    ...binaryMeta, ...range(binary.subarray(chunkSize - 2, chunkSize + 4), chunkSize - 2, false),
  });
  assert.deepEqual(inspect("binary.bin", { offset: 0 }), {
    ...binaryMeta, ...range(binary.subarray(0, 16 * 1024), 0, false),
  });
  assert.deepEqual(inspect("binary.bin", { offset: binary.length }), {
    ...binaryMeta, ...range(Buffer.alloc(0), binary.length, true),
  });
  for (const length of [0, -1, 1.5, chunkSize + 1, "1"])
    assert.throws(() => inspect("binary.bin", { length }), /byte length/);
  for (const offset of [-1, 1.5, binary.length + 1, "0"])
    assert.throws(() => inspect("binary.bin", { offset }), /byte offset/);

  assert.deepEqual(inspect("empty.txt"), {
    path: "empty.txt", mode: 0o644, blob: digest(""), size: 0, snapshot,
  });
  assert.deepEqual(inspect("missing.txt", { version: null, length: 1 }), {
    path: "missing.txt", mode: 0o644, blob: null, size: 0, snapshot,
    ...range(Buffer.alloc(0), 0, true),
  });

  const key = "project-version:file:" + binaryMeta.blob;
  const { parts, size } = f.store.get<{ parts: string[]; size: number }>(key)!;
  f.store.set(key, { parts, size });
  f.store.statement("UPDATE project_file_chunks SET bytes=? WHERE hash=?").run(
    Buffer.alloc(chunkSize), parts[0]!,
  );
  assert.deepEqual(inspect("binary.bin"), binaryMeta);
  assert.deepEqual(inspect("binary.bin", { offset: chunkSize }), {
    ...binaryMeta, ...range(binary.subarray(chunkSize), chunkSize, true),
  });
  assert.throws(() => inspect("binary.bin", { offset: chunkSize - 1 }), /Corrupt project file chunk/);
});

test("compact reads recover uploads and retain exact proposal history across deletion and restore", (t) => {
  const f = fixture(t);
  const path = "resume.txt";
  const original = "before the upload\n";
  const base = digest(original);
  writeFileSync(join(f.root, path), original);
  chmodSync(join(f.root, path), 0o644);
  const opened = f.call("open", { paths: [path] });
  assert.ok("head" in opened && typeof opened.head === "string");
  const initial = opened.head;
  const target = { id: "edit", path };
  f.call("assign", { id: target.id, paths: [path], title: "Update file", brief: "Preserve each revision." });
  const read = (args: Record<string, unknown> = {}) => f.call("read", { ...target, ...compact, ...args });
  const edit = (action: string, args: Record<string, unknown> = {}) =>
    f.call(action, { ...target, ...compact, ...args }, f.worker);
  const status = () => {
    const response = f.call("status");
    assert.ok("revision" in response && typeof response.revision === "number");
    return response;
  };
  const start = { version: base, offset: 0, text: "AQI=", final: false };
  assert.deepEqual(edit("chunk", start), { offset: 2, version: base });
  f.reopen();
  const working = { blob: base, mode: 0o644, size: Buffer.byteLength(original) };
  const expected = {
    path, base, proposal: base, version: base, mode: 0o644, size: working.size,
    edits: 0, snapshot: initial, working,
  };
  assert.deepEqual(read(), { ...expected, upload: { base, size: 2 } });
  assert.throws(() => edit("chunk", start), /offset/);
  assert.throws(() => edit("handoff", { evidence: "too early" }), /Finish uploading/);
  edit("chunk", { version: base, offset: 2, text: "/wA=", final: true });
  const bytes = Buffer.from([1, 2, 255, 0]);
  const proposal = digest(bytes);
  assert.deepEqual(read({ offset: 1, length: 2 }), {
    ...expected, proposal, version: proposal, size: 4, edits: 1,
    ...range(bytes.subarray(1, 3), 1, false),
  });
  assert.throws(() => read({ version: digest("unknown") }), /recorded history/);
  edit("remove", { version: proposal });
  assert.deepEqual(read({ offset: 0 }), {
    ...expected, proposal: null, version: null, size: 0, edits: 2,
    ...range(Buffer.alloc(0), 0, true),
  });
  assert.deepEqual(read({ version: proposal, offset: 0 }), {
    ...expected, proposal: null, version: proposal, size: 4, edits: 2,
    ...range(bytes, 0, true),
  });
  const full = f.call("read", { ...target, ...legacy, version: base });
  assert.ok("versions" in full && full.versions);
  assert.equal(full.versions.length, 2);
  assert.equal(Reflect.get(full, "text"), original);
  assert.deepEqual(full, f.call("read", { ...target, version: base }));

  const handoff = edit("handoff", { evidence: "Deletion reviewed after upload." });
  assert.ok("assignments" in handoff && handoff.assignments);
  assert.equal(handoff.assignments[0]?.handedOff?.runId, f.worker.runId);
  assert.deepEqual(edit("handoff", { evidence: "Deletion reviewed after upload." }), handoff);
  const integrated = f.call("integrate", { id: target.id, revision: status().revision });
  assert.ok("head" in integrated);
  assert.throws(() => f.call("inspect", { ...compact, path, version: base }), /version changed/);
  assert.deepEqual(f.call("inspect", { ...compact, path, version: null }), {
    path, blob: null, mode: 0o644, snapshot: integrated.head, size: 0,
  });
  const restored = f.call("restore", {
    snapshot: initial, evidence: "Recover original", revision: status().revision,
  });
  assert.ok("head" in restored);
  assert.notEqual(restored.head, initial);
  assert.deepEqual(read({ version: proposal, offset: 0 }), {
    ...expected, snapshot: restored.head, proposal: null, version: proposal, size: 4, edits: 2,
    ...range(bytes, 0, true),
  });
});

test("compact status only suppresses matching managed board revisions", (t) => {
  const f = fixture(t);
  f.call("open", { paths: [] });
  const status = (args: Record<string, unknown> = {}) => f.call("status", args);
  const current = status();
  assert.ok("snapshot" in current && "revision" in current && typeof current.revision === "number");
  assert.deepEqual(status({ ...compact, sinceRevision: current.revision }), {
    revision: current.revision, snapshot: current.snapshot, unchanged: true,
  });
  assert.deepEqual(status({ ...compact }), current);
  assert.deepEqual(status({ ...legacy, sinceRevision: current.revision }), current);
  assert.deepEqual(status({ ...compact, sinceRevision: current.revision + 10 }), current);
  f.call("assign", { id: "edit", paths: ["future.txt"], title: "Add", brief: "Add a file." });
  const changed = status({ ...compact, sinceRevision: current.revision });
  assert.deepEqual(changed, status());
  assert.ok("assignments" in changed && changed.assignments);
  assert.equal(changed.assignments[0]?.id, "edit");
});

test("compact linked status still reports out-of-band Git index movement", (t) => {
  const f = fixture(t, true);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
  git(f.root, "init", "-qb", "main");
  writeFileSync(join(f.root, "linked.txt"), "linked source");
  git(f.root, "add", "linked.txt");
  git(f.root, "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "seed");
  mkdirSync(dirname(f.owner.checkout), { recursive: true });
  git(f.root, "worktree", "add", "-qb", "team", f.owner.checkout);
  f.call("open");
  const before = f.call("status");
  assert.ok("git" in before && before.git && "revision" in before);
  writeFileSync(join(f.owner.checkout, "linked.txt"), "staged elsewhere");
  chmodSync(join(f.owner.checkout, "linked.txt"), 0o644);
  git(f.owner.checkout, "add", "linked.txt");
  const after = f.call("status", { ...compact, sinceRevision: before.revision });
  assert.ok("git" in after && after.git && "revision" in after);
  assert.equal(after.revision, before.revision);
  assert.notEqual(after.git.index, before.git.index);
  assert.deepEqual(after, f.call("status"));
  assert.deepEqual(f.call("inspect", { ...compact, path: "linked.txt" }), {
    blob: digest("staged elsewhere"), mode: 0o644, text: "staged elsewhere",
  });
});

test("discussion pages from either end without acknowledging another reader's messages", (t) => {
  const f = fixture(t);
  f.call("open", { paths: [] });
  const discussion = (args: Record<string, unknown>) =>
    f.call("discussion", { ...compact, ...args });
  assert.deepEqual(discussion({ after: 0 }), { messages: [], nextAfter: 0, hasMore: false });
  const post = (i: number) => f.call("discuss", { text: "message " + i });
  for (let i = 1; i <= 25; i++) post(i);
  post(25);
  const first = workspaceDiscussion(f.store, f.owner.environmentId, f.owner.checkout, undefined, 0);
  assert.deepEqual(first.messages.map((m) => m.text), Array.from({ length: 12 }, (_, i) => "message " + (i + 1)));
  assert.equal(first.hasMore, true);
  assert.equal(first.nextAfter, first.messages[11]?.cursor);
  assert.deepEqual(discussion({ after: 0 }), first);
  const second = discussion({ after: first.nextAfter });
  assert.ok("messages" in second && "nextAfter" in second);
  assert.deepEqual(second.messages.map((m) => m.text), Array.from({ length: 12 }, (_, i) => "message " + (i + 13)));
  assert.equal(second.hasMore, true);
  post(26);
  const last = discussion({ after: second.nextAfter });
  assert.ok("messages" in last && "nextAfter" in last);
  assert.deepEqual(last.messages.map((m) => m.text), ["message 25", "message 26"]);
  assert.equal(last.hasMore, false);
  assert.deepEqual(discussion({ after: last.nextAfter }), {
    messages: [], nextAfter: last.nextAfter, hasMore: false,
  });
  const reverse = workspaceDiscussion(f.store, f.owner.environmentId, f.owner.checkout);
  assert.deepEqual(reverse.messages.map((m) => m.text), Array.from({ length: 12 }, (_, i) => "message " + (i + 15)));
  assert.equal(reverse.before, reverse.messages[0]?.cursor);
  const older = workspaceDiscussion(f.store, f.owner.environmentId, f.owner.checkout, reverse.before);
  assert.deepEqual(older.messages.map((m) => m.text), Array.from({ length: 12 }, (_, i) => "message " + (i + 3)));
  const oldest = workspaceDiscussion(f.store, f.owner.environmentId, f.owner.checkout, older.before);
  assert.deepEqual(oldest.messages.map((m) => m.text), ["message 1", "message 2"]);
  assert.equal(oldest.before, null);
  assert.throws(() => discussion({ after: -1 }), /nextAfter/);
  assert.throws(() => discussion({ before: 1, after: 0 }), /either before or after/);
});
