// Run with a built development binary. Only disposable databases are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, symlinkSync, statSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

import { createHash, randomBytes } from "node:crypto";
import { projectRecoveryProof } from "../apps/server/src/totProjectRecovery.ts";
import { readMemory } from "../../src/memory.ts";
import { memoryPage } from "../../src/memory-settings.ts";
import { correctFact, rememberedOwnerName, listMemory, exportPersonalMemory, forgetFromSettings, forgetJournalEntry } from "../../src/personal-memory.ts";
import { PromptStash } from "../../src/prompt-stash.ts";
import { hostIdentityView, hostUpdateBoundaryView } from "../../src/host-update-boundary.ts";
import { editProjectContext, seedProjectContext } from "../../src/project-context.ts";
import { Store } from "../../src/store.ts";

let url, headers;
const binary = resolve(process.argv[2]);
const directory = mkdtempSync(join(tmpdir(), "tot-blood-"));
const gatewayKey = randomBytes(32).toString("hex");
writeFileSync(join(directory, "tot-dev.gateway.key"), gatewayKey, { mode: 0o600 });
const store = new Store(directory);
const stash = new PromptStash(store);
const file = join(directory, "tot-dev.sqlite");
const prompt = (id) => ({
  id: String(id), createdAt: new Date(1700000000000 + id).toISOString(),
  prompt: "Hello 🩸", attachments: [], droppedImageNames: [], files: [{ name: "a.txt" }],
});
let child;
async function start() {
  child = spawn(binary, [], { cwd: directory, env: { ...process.env, TOT_BLOOD_PORT: "0", TOT_BLOOD_CODEX: "" }, stdio: ["ignore", "pipe", "inherit"] });
  const ready = once(child, "spawn");
  const lines = createInterface({ input: child.stdout });
  const announced = once(lines, "line", { signal: AbortSignal.timeout(5000) });
  await ready;
  const [origin] = await Promise.race([
    announced,
    once(child, "exit").then(() => [null]),
  ]);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  url = origin + "/api/prompt-stash";
  headers = { Origin: origin, "x-tot-request": "1", "Content-Type": "application/json" };
}
async function stop() {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, "exit");
    child.kill();
    await exit;
  }
}
async function compareViews() {
  const read = async path => (await fetch(new URL(path, url), { headers })).json();
  const identity = await read("/api/machines?identity=1");
  if (!store.get("pairing:instanceId")) {
    assert.match(identity.instanceId, /^[0-9a-f-]{36}$/);
    store.set("pairing:instanceId", identity.instanceId);
    assert.match(identity.chatEnvironmentId, /^[0-9a-f-]{36}$/);
    store.set("chat-t3-runtime", { environmentId: identity.chatEnvironmentId });
  }
  assert.deepEqual(identity, hostIdentityView(store, {
    version: "0.1.0-dev", sourceCommit: null, workerEnvironmentId: null, projectExecution: null,
  }));
  assert.deepEqual(await read("/api/device-access"), { requiresPairing: false, paired: false });
  assert.deepEqual(await read("/api/instruction-history"), { history: store.get("instruction-history") ?? [] });
  assert.deepEqual(await read("/api/host-update-boundary"), hostUpdateBoundaryView(store));
}
async function comparePairing() {
  const origin = headers.Origin;
  const instance = { "X-Tot-Instance": store.get("pairing:instanceId") };
  const post = (path, body, extra = {}) => fetch(new URL(path, url), {
    method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  const invite = async access => {
    const response = await post("/api/machines/invite", { origin, access, label: "Client" });
    assert.equal(response.status, 200);
    const grant = await response.json();
    assert.equal(grant.protocol, "tot-pairing-v1");
    assert.match(grant.code, /^[\w-]{43}$/);
    return grant.code;
  };
  const exchange = code => post("/pairing/exchange", { code, deviceLabel: "Laptop" }, instance);
  const cancelled = await invite("read");
  assert.equal((await post("/api/machines/revoke", { code: cancelled })).status, 200);
  assert.equal((await exchange(cancelled)).status, 401);
  for (const access of ["read", "control"]) {
    const code = await invite(access);
    const result = await exchange(code);
    assert.equal(result.status, 201);
    const device = await result.json();
    assert.equal(device.tokenHash, undefined);
    assert.equal((await exchange(code)).status, 401);
    const auth = { ...instance, Authorization: "Bearer " + device.accessToken };
    const read = () => fetch(url, { headers: { ...headers, ...auth } });
    assert.equal((await read()).status, 200);
    assert.equal((await post("/api/projects/add", { workspaceRoot: directory }, auth)).status, access === "control" ? 400 : 403);
    assert.equal((await post("/api/prompt-stash", {}, auth)).status, access === "control" ? 200 : 403);
    assert.equal((await fetch(url + "?credential=test", { headers: { ...headers, ...auth } })).status, 400);
    assert.equal((await post("/pairing/revoke", {}, auth)).status, 200);
    assert.equal((await read()).status, 401);
  }
  for (const name of ["X-Forwarded-Host", "Tailscale-User-Login", "Forwarded"]) {
    assert.equal((await fetch(url, { headers: { ...headers, [name]: "test" } })).status, 403);
  }
  console.log("pairing and revocation passed");
}
async function compareRegistration() {
  const post = (action, body) => fetch(new URL("/api/projects/" + action, url), {
    method: "POST", headers, body: JSON.stringify(body),
  });
  const add = (workspaceRoot, title) => post("add", { workspaceRoot, title });
  const privateRoot = join(directory, "tot-dev.execution", "workspace");
  const alias = join(directory, "alias");
  const root = realpathSync(mkdtempSync(join(directory, "project-")));
  symlinkSync(root, alias);
  for (const path of ["relative", privateRoot, file, join(directory, "missing")])
    assert.equal((await add(path)).status, 400, path);
  const hash = value => createHash("sha256").update(value).digest("hex");
  const id = "tot-project:" + hash(root).slice(0,32);
  const project = await (await add(alias, "  First  ")).json();
  assert.equal(project.id, id, JSON.stringify(project));
  assert.equal(project.workspaceRoot, root);
  assert.equal(project.title, "First");
  assert.deepEqual(await (await add(root, "Second")).json(), project);
  const requestId = "AA123456-1234-1234-1234-123456789012";
  const create = requestId => post("create-workspace", { title: "Second", requestId });
  assert.equal((await create("../outside")).status, 400);
  const second = await (await create(requestId)).json();
  assert.equal(second.workspaceRoot, join(realpathSync(directory), "tot-dev.execution","project-workspaces", requestId.toLowerCase()));
  assert.equal(statSync(second.workspaceRoot).mode & 0o777, 0o700);
  const env = store.get("chat-t3-runtime").environmentId;
  seedProjectContext(store, env, id);
  const key = "project-context:" + JSON.stringify([env,id]);
  const context = change => post("context", { projectId: id, change });
  assert.equal((await post("context", { projectId: "missing" })).status, 404);
  assert.deepEqual(await (await context()).json(), store.get(key));
  const instructions = { kind: "instructions", text: "  edited  ", revision: 0 };
  assert.deepEqual(await (await context(instructions)).json(), editProjectContext(store, env, id, instructions));
  for (const change of [
    instructions, { kind: "instructions", text: "🩸".repeat(2049), revision: 1 },
    { kind: "add", name: "../file", text: "no", revision: 1 },
    { kind: "add", name: "doc", text: "x".repeat(24576), revision: 1 },
    { kind: "remove", id: "unknown", revision: 1 },
  ]) {
    const result = await context(change);
    assert.equal(result.status, 400);
    const { error } = await result.json();
    assert.throws(() => editProjectContext(store, env, id, change), { message: error });
  }
  const addDoc = { kind: "add", name: "  doc  ", text: "line 1\nline 2 🩸", revision: 1 };
  const updated = await (await context(addDoc)).json();
  const expected = editProjectContext(store, env, id, addDoc);
  assert.match(updated.documents[0].id, /^[0-9a-f-]{36}$/);
  expected.documents[0].id = updated.documents[0].id;
  store.set(key, expected);
  assert.deepEqual(updated, expected);
  await stop();
  const host = new DatabaseSync(file);
  assert.deepEqual(JSON.parse(host.prepare("SELECT value FROM settings WHERE key=?").get(key).value), store.get(key));
  host.exec("DELETE FROM settings WHERE key='discovery'");
  host.close();
  await start();
  assert.deepEqual(await (await context()).json(), expected);
  const remove = { kind: "remove", id: updated.documents[0].id, revision: 2 };
  assert.deepEqual(await (await context(remove)).json(), editProjectContext(store, env, id, remove));
  const restored = await (await fetch(new URL("/api/projects", url), { headers })).json();
  assert.deepEqual(restored.projects, [project, second]);
  assert.deepEqual(await (await add(alias)).json(), project);
  assert.deepEqual(await (await create(requestId.toLowerCase())).json(), second);
  const saved = new DatabaseSync(file, { readOnly: true });
  assert.equal(JSON.parse(saved.prepare("SELECT value FROM settings WHERE key=?").get(key).value).instructions, "edited");
  saved.close();
  const execution = new DatabaseSync(join(directory,"tot-dev.execution.sqlite"), { readOnly: true });
  const events = execution.prepare("SELECT command_id FROM orchestration_events ORDER BY sequence").all();
  assert.deepEqual(events.map(e => e.command_id), [id, second.id].map(value => "tot-project-create:" + hash(value)));
  execution.close();
  console.log("two registrations, two creation events after retries and restart");
}
async function compareProjects() {
  const request = async (path, data) => fetch(new URL("/api/" + path, url), data
    ? { method: "POST", headers, body: JSON.stringify(data) }
    : { headers });
  assert.equal((await request("projects/add", { workspaceRoot: directory })).status, 400);
  const index = await (await request("projects")).json();
  assert.deepEqual(index.projects, store.get("discovery").projects);
  assert.equal(index.ready, true);
  assert.equal(index.importSource.state, "disconnected");
  const id = store.get("project-bot-thread:parent");
  assert.deepEqual(await (await request("projects/opened", { environmentId: "chat", projectId: "p1" })).json(), { ok: true });
  assert.equal((await request("projects/pin", { id: "unknown", pinned: true })).status, 404);
  for (const pinned of [true, true, false]) {
    assert.deepEqual(await (await request("projects/pin", { id, pinned })).json(), { ok: true, pinned });
    const database = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(JSON.parse(database.prepare("SELECT value FROM settings WHERE key='project-pins:chat'").get().value), pinned ? ["p1"] : []);
    database.close();
  }
  const migration = await (await request("runtime/migration")).json();
  assert.equal(migration.handoff.threadId, "child");
  assert.equal(migration.handoff.privateData, undefined);
  console.log("project inventory, pinning and migration passed");
}
async function compareRecovery() {
  const claim = {
    projectId: "p1", parentThreadId: "parent", threadId: "child", runIds: ["retry","accepted"], originalTaskId: null,
  };
  const check = (input, key = gatewayKey) => {
    const body = JSON.stringify(input);
    return fetch(new URL("/chat/project-limit-recovery", url), {
      method: "POST", body, headers: { authorization: "Bearer " + projectRecoveryProof(key, body), "Content-Type": "application/json" },
    });
  };
  assert.equal((await check(claim, "wrong")).status, 403);
  assert.deepEqual(await (await check(claim)).json(), { allowed: true });
  for (const patch of [{ projectId: "other" }, { threadId: "other" }, { runIds: ["retry"] }, { runIds: ["stopped", "accepted"] }, { runIds: ["held"] }]) {
    assert.deepEqual(await (await check({ ...claim, ...patch })).json(), { allowed: false });
  }
  console.log("signed recovery and stop gates passed");
}
async function compareMemory() {
  const request = (path, data) => fetch(new URL("/api/" + path, url), data
    ? { method: "POST", headers, body: JSON.stringify(data) }
    : { headers });
  const name = async () => {
    const response = await request("profile/name");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { name: rememberedOwnerName(store) });
  };
  await name();
  for (const options of [{}, {limit:1}, {before:"m2"}, {query:"fixture"}, {query:"orchid"}, {projectId:"p1", query:"orchid"}, {query:"the"}]) {
    const params = new URLSearchParams(options);
    if (options.query) params.set("q", options.query);
    const response = await request("memory?" + params);
    assert.equal(response.status, 200, JSON.stringify(options));
    assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(readMemory(store, options))), JSON.stringify(options));
  }
  assert.equal((await request("memory?before=unknown")).status, 400);
  assert.equal((await request("memory?projectId=p1&before=m1")).status, 400);
  const exported = await request("memory/export");
  assert.equal(exported.status, 200);
  assert.equal(await exported.text(), exportPersonalMemory(store));
  assert.deepEqual(await (await request("memory/facts")).json(), listMemory(store));
  for (const view of ["current", "review", "history", "current&page=3", "current&q=fixture"]) {
    const params = new URLSearchParams("view=" + view);
    assert.deepEqual(await (await request("memory/facts?" + params)).json(), memoryPage(store, params));
  }
  const note = { id: "journal-1" };
  assert.deepEqual(await (await request("memory/journal/forget", note)).json(), forgetJournalEntry(store, note));
  const forget = { key: "test.0" };
  assert.deepEqual(await (await request("memory/forget", forget)).json(), forgetFromSettings(store, forget));
  assert.deepEqual(await (await request("memory/facts")).json(), listMemory(store));
  const entry = listMemory(store).facts.find(row => row.key === "test.3");
  const action = { key: entry.key, projectId: entry.scope, status: entry.status, previousValue: entry.value, date: entry.updatedAt, action: "archive" };
  assert.equal((await request("memory/fact", action)).status, 200);
  assert.equal((await request("memory/fact", action)).status, 400);
  for (const value of ["Robin", "Renée", "Renée"]) {
    correctFact(store, { key: "owner.name", category: "profile", value });
    const result = await request("profile/name", { name: value });
    assert.equal(result.status, 200);
    await name();
  }
  for (const value of ["blue", "green", "green"]) {
    const fact = { category: "preference", key: "color", value };
    const response = await request("memory/fact", fact);
    assert.deepEqual(await response.json(), correctFact(store, fact));
  }
  assert.equal((await request("profile/name", { name: "token=example" })).status, 400);
  assert.equal((await request("memory/fact", { projectId: "unknown", key: "k", category: "project", value: "private" })).status, 400);
  console.log("profile and corrections passed");
}
async function compare(label, change, known = null) {
  if (change) {
    const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(change) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), stash.apply(change), label);
  }
  const response = await fetch(url + (known === null ? "" : "?revision=" + known), { headers });
  assert.equal(response.status, 200);
  const actual = await response.json();
  assert.deepEqual(actual, stash.read(known), label);
  console.log(label, actual.revision, actual.entries?.length ?? "unchanged");
}
try {
  await start();
  await compare("empty");
  await compareViews();
  await compareRegistration();
  assert.equal((await fetch(url, { method: "POST", body: "{}" })).status, 403);
  assert.equal((await fetch(url, { headers: { Origin: "https://example.org" } })).status, 403);
  await stop();
  stash.apply({ put: [prompt(1)] });

  for (const [key, value] of Object.entries({
    "prompt-stash": store.get("prompt-stash"),
    "instruction-history": [{ text: "previous", replacedAt: prompt(1).createdAt }],
    "chat-t3-runtime": { environmentId: "chat" },
    "tot-project-import-source": { environmentId: "previous" },
    "coordinator-backend": "tot-provider",
    "chat-current-session": "test",
    "chat-session:test": { state: "running", activeRunId: "run", messages: ["private"] },
  })) {
    store.set(key, value);

  }
  for (let i = 0; i < 30; i++) {
    correctFact(store, { key: "test." + i, category: "preference", value: "fixture-" + i });
  }
  correctFact(store, { key: "test.0", category: "preference", value: "modified" });
  store.db.prepare("UPDATE memory_facts SET value=? WHERE key=?").run("password=example", "test.2");
  store.db.prepare("INSERT INTO memory_journal VALUES(?,?,?,?,?,?)")
    .run("journal-1", "__workspace__", "note", "test journal", '{"kind":"user","reference":"test"}', new Date().toISOString());
  store.set("discovery", { projects: [{ id: "p1", title: "Project One" }] });
  const add = store.db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)");
  for (const [id, project] of [["m1", "__workspace__"], ["m2","p1"], ["m3","hidden"]]) {
    add.run(id, project, "user", "orchid " + id, null, "2026-01-01T00:00:00Z");
  }
  store.set("connection", { owner: "tot", environmentId: "chat" });
  store.set("chat-session:test", { ...store.get("chat-session:test"), id: "test", environmentId: "chat", backend: "tot-t3" });
  const hash = createHash("sha256").update(JSON.stringify(["chat","p1"])).digest("hex");
  store.set("project-bot-thread:parent", "project-bot-" + hash.slice(0,24));
  for (const runId of ["accepted", "held"]) {
    store.set("acting-for:chat:child:run:" + runId, {
      originId: "origin-" + runId, environmentId: "chat", threadId: "child", route: "child", projectId: "p1", runId,
    });
  }
  store.set("stopped-run:stopped", true);
  store.set("ordered-work", { items: [{ workId: "origin-held", gate: "deferred" }] });
  store.set("runtime-migration", { handoff: { threadId: "child", privateData: "private" } });
  await backup(store.db, file);
  await start();
  await compare("import");
  await comparePairing();
  await compareRecovery();
  await compareProjects();
  await compareMemory();
  await compareViews();
  await compare("retry", { put: [prompt(1)] }, 1);
  await compare("duplicate ID", { put: [{ ...prompt(1), prompt: "superseded" }, prompt(1)] });
  await compare("edit", { put: [{ ...prompt(1), prompt: "changed" }] });
  await compare("remove", { remove: ["1"], put: [prompt(1)] });
  await compare("stale client", { put: [prompt(1)] });
  await compare("capacity", { put: Array.from({ length: 20 }, (_, i) => prompt(i + 2)) });
  await compare("evict", { put: [prompt(22)] });
  await compare("replay evicted", { put: [prompt(2)] });
  const bad = await fetch(url, { method: "POST", headers, body: JSON.stringify({ put: [prompt(23), {}] }) });
  assert.equal(bad.status, 400);
  await compare("invalid batch");
  await compare("removal history", { remove: Array.from({ length: 401 }, (_, i) => "old-" + i) });
  await stop();
  await start();
  await compare("restart");
  await compare("large prompt", { put: [{ ...prompt(24), prompt: "x".repeat(1100000) }] });
  await compare("delete large prompt", { remove: ["24"] });
  await stop();
  const saved = new DatabaseSync(file, { readOnly: true });
  assert.deepEqual(JSON.parse(saved.prepare("SELECT value FROM settings WHERE key='prompt-stash'").get().value), store.get("prompt-stash"));
  saved.close();
} finally {
  await stop();
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
